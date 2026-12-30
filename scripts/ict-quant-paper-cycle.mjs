#!/usr/bin/env node
/**
 * Bounded, disposable-only proof of ICT → Quant → Risk → Paper entry.
 *
 * Reads a fresh queued quant.analyze task produced by the ICT bridge, runs the
 * REAL Quant engine on REAL public Binance data obtained through the existing
 * allowlisted proxy, records the decision through the SQL RPC, sizes it with
 * the REAL Risk Engine budget, then executes a paper-only virtual entry.
 *
 * No credentials, no private account, no order, no withdrawal, no deployment.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const connection = process.env.RADAR_TEST_PG_URL || '';
const proxy = (process.env.RADAR_TEST_BINANCE_PROXY || '').replace(/\/$/, '');
if (!connection || !proxy) throw new Error('RADAR_TEST_PG_URL and RADAR_TEST_BINANCE_PROXY are required');
let target;
try { target = new URL(connection); } catch { throw new Error('RADAR_TEST_PG_URL must be a PostgreSQL URI'); }
if (!['localhost', '127.0.0.1'].includes(target.hostname) || !/test/i.test(target.pathname.replace(/^\//, ''))) {
  throw new Error('refusing non-disposable database');
}

// Keep in parity with the Edge Quant Agent CANDLE_FETCH_LIMIT (300). The old
// 250-candle fetch made the two Batch42 SIZING formulas (257 raw returns)
// structurally unavailable in this driver while registered in the engine.
const CANDLE_FETCH_LIMIT = 300;
const psql = (sql, tuplesOnly = false) => execFileSync('psql', [
  connection, '-X', '-q', '-v', 'ON_ERROR_STOP=1',
  ...(tuplesOnly ? ['-A', '-t'] : []), '-c', sql,
], { encoding: 'utf8' }).trim();
const literal = (value) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

function fetchJson(url) {
  // curl is used here because the sandboxed Node fetch stack intermittently
  // times out to the public proxy; curl respects the same read-only URL.
  const text = execFileSync('curl', ['-sS', '--max-time', '20', '-H', 'accept: application/json', url],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  try { return JSON.parse(text); } catch { throw new Error('PROXY_JSON_INVALID'); }
}
const klines = (symbol, interval, limit = CANDLE_FETCH_LIMIT) =>
  `${proxy}/api/quant/binance?path=${encodeURIComponent('/fapi/v1/klines')}&symbol=${symbol}&interval=${interval}&limit=${limit}`;
const bookTicker = (symbol) =>
  `${proxy}/api/quant/binance?path=${encodeURIComponent('/fapi/v1/ticker/bookTicker')}&symbol=${symbol}`;
const depth = (symbol) =>
  `${proxy}/api/quant/binance?path=${encodeURIComponent('/fapi/v1/depth')}&symbol=${symbol}&limit=50`;
const exchangeInfo = (symbol) =>
  `${proxy}/api/quant/binance?path=${encodeURIComponent('/fapi/v1/exchangeInfo')}&symbol=${symbol}`;

function parseCandles(payload, intervalMs, now) {
  if (!Array.isArray(payload)) throw new Error('KLINE_SCHEMA_INVALID');
  const result = [];
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 7) throw new Error('KLINE_SCHEMA_INVALID');
    const [openTime, open, high, low, close, volume, closeTime] = row.map(Number);
    if (![openTime, open, high, low, close, volume, closeTime].every(Number.isFinite)
      || openTime <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)) throw new Error('KLINE_VALUE_INVALID');
    if (closeTime < now && closeTime >= openTime + intervalMs - 1) result.push({ openTime, open, high, low, close, volume });
  }
  if (result.length < 120) throw new Error('INSUFFICIENT_CLOSED_CANDLES');
  for (let i = 1; i < result.length; i += 1) {
    if (result[i].openTime - result[i - 1].openTime !== intervalMs) throw new Error('KLINE_INTERVAL_GAP');
  }
  return result.slice(-CANDLE_FETCH_LIMIT);
}
function parseTicker(payload, symbol) {
  if (!payload || typeof payload !== 'object') throw new Error('BOOK_TICKER_INVALID');
  const bidPrice = Number(payload.bidPrice), bidQty = Number(payload.bidQty);
  const askPrice = Number(payload.askPrice), askQty = Number(payload.askQty);
  if (![bidPrice, bidQty, askPrice, askQty].every(Number.isFinite) || bidPrice <= 0
    || askPrice < bidPrice || bidQty < 0 || askQty < 0) throw new Error('BOOK_TICKER_INVALID');
  return { symbol, bidPrice, bidQty, askPrice, askQty };
}
function parseOrderBook(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('ORDER_BOOK_INVALID');
  const side = (value) => {
    if (!Array.isArray(value) || value.length < 5) throw new Error('ORDER_BOOK_INVALID');
    return value.slice(0, 100).map((level) => {
      if (!Array.isArray(level) || level.length < 2) throw new Error('ORDER_BOOK_INVALID');
      const price = Number(level[0]), qty = Number(level[1]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty < 0) throw new Error('ORDER_BOOK_INVALID');
      return { price, qty };
    });
  };
  return { bids: side(payload.bids), asks: side(payload.asks) };
}

const { createDefaultEngine } = await import('../src/quant/quantEngine.ts');
const { selectExternalBenchmark } = await import('../src/quant/benchmark-input.mts');
const { buildQuantSignal } = await import('../supabase/functions/nexus-quant-agent/signal.js');
const { PAPER_MVP_CONFIG, requirePaperMvpConfig } = await import('../src/paper/mvp-config.mts');
const { sizeAcceptedDecision } = await import('../src/paper/decision-sizing.mts');
const { parsePublicExchangeInfoFilters } = await import('../src/paper/symbol-filters.mts');
const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
const config = requirePaperMvpConfig(PAPER_MVP_CONFIG);

// Retire older scan tasks from previous cycle-evidence runs so the
// single-worker claim selects the bridge task deterministically.
psql(`update nexus.tasks set status='succeeded',lease_owner=null,lease_expires_at=null,
  output_ref='superseded cycle evidence' where task_type='quant.universe_scan'
  and requested_by='system:ict-scanner' and status='queued'`);
// Release any task left claimed by a previous interrupted proof run so the
// single-worker concurrency gate can claim the bridge task.
for (const stale of psql(`select id::text||'|'||fencing_token::text from nexus.tasks
  where lease_owner='ict-quant-paper-cycle' and status in ('claimed','running')`, true).split('\n').filter(Boolean)) {
  const [id, token] = stale.split('|');
  psql(`select public.nexus_finish_task('${id}'::uuid,'ict-quant-paper-cycle',${token}::bigint,false,null,'superseded proof run')`);
}
const taskRow = psql(`select id::text||'|'||coalesce(fencing_token::text,'0')||'|'||coalesce(input_ref::text,'{}')
  from nexus.tasks where requested_by='system:ict-quant-bridge' and status='queued'
  order by created_at desc limit 1`, true);
if (!taskRow) throw new Error('NO_FRESH_ICT_QUANT_TASK');
const [taskId, beforeToken, inputText] = taskRow.split('|');
const input = JSON.parse(inputText);
const symbol = String(input.symbol || '');
const ictResultId = Number(input.ict_result_id);
if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol) || !Number.isSafeInteger(ictResultId)) throw new Error('BRIDGE_INPUT_INVALID');

const claimed = psql(`select public.nexus_claim_task('ict-quant-paper-cycle',90)::text`, true);
if (!claimed) throw new Error('CLAIM_FAILED');
const nowToken = psql(`select fencing_token::text||'|'||status from nexus.tasks where id='${taskId}'::uuid`, true);
const [token, status] = nowToken.split('|');
if (status !== 'claimed' || !/^\d+$/.test(token)) throw new Error(`CLAIM_INVALID:${nowToken}`);
if (psql(`select public.nexus_start_task('${taskId}'::uuid,'ict-quant-paper-cycle',${token}::bigint,90)`, true) !== 't') {
  throw new Error('START_FAILED');
}

const now = Date.now();
const intervalMs = 300_000;
const [btcRaw, ethRaw, targetRaw, tickerRaw, depthRaw, infoRaw] = await Promise.all([
  fetchJson(klines('BTCUSDT', '5m')), fetchJson(klines('ETHUSDT', '5m')),
  fetchJson(klines(symbol, '5m')), fetchJson(bookTicker(symbol)), fetchJson(depth(symbol)),
  fetchJson(exchangeInfo(symbol)),
]);
const publicFilters = parsePublicExchangeInfoFilters(infoRaw, symbol);
const btc = parseCandles(btcRaw, intervalMs, now);
const eth = parseCandles(ethRaw, intervalMs, now);
const candles = symbol === 'BTCUSDT' ? btc : symbol === 'ETHUSDT' ? eth : parseCandles(targetRaw, intervalMs, now);
const ticker = parseTicker(tickerRaw, symbol);
const orderBook = parseOrderBook(depthRaw);
const benchmark = selectExternalBenchmark({ symbol, series: { BTCUSDT: btc, ETHUSDT: eth } });
if (!benchmark) throw new Error('QUANT_EXTERNAL_BENCHMARK_UNAVAILABLE');

const engine = createDefaultEngine();
// Build rolling formula history from the real closed candles, exactly as the
// production agent accumulates it, so warm-up gates are evaluated fairly.
// The latest real book snapshot is reused for the warm-up bars (labelled below).
for (let i = 120; i < candles.length; i += 1) {
  engine.evaluateAll({
    symbol, timeframe: 'M5', candles: candles.slice(0, i + 1),
    benchmarkCandles: benchmark.benchmarkCandles.slice(0, i + 1),
    peerCandles: Object.fromEntries(Object.entries(benchmark.peerCandles)
      .map(([peer, series]) => [peer, series.slice(0, i + 1)])),
    ticker, orderBook, now,
  });
}
const snapshot = engine.evaluateAll({
  symbol, timeframe: 'M5', candles, benchmarkCandles: benchmark.benchmarkCandles,
  peerCandles: benchmark.peerCandles, ticker, orderBook, now,
});
// Tick size and paper sizing filters come from real public Binance USD-M
// exchangeInfo through the existing allowlisted proxy (no credentials/orders).
const tickSize = publicFilters.tickSize;
const signal = buildQuantSignal({ snapshot, candles, ticker, now, intervalMs, tickSize });
const referencePrice = (ticker.bidPrice + ticker.askPrice) / 2;
const quantResult = {
  schema_version: 'quant-agent-result.v1', status: 'analysis_complete', symbol, timeframe: 'M5',
  as_of: new Date(now).toISOString(), generated_at: new Date(now).toISOString(),
  source_bar_as_of: new Date(candles.at(-1).openTime + intervalMs).toISOString(),
  reference_price: referencePrice, tick_size: tickSize, signal,
  proposal: signal.trade_plan,
  engine: { formula_count: snapshot.formulas.length,
    evaluated_count: snapshot.formulas.filter((f) => f.raw !== null).length },
  snapshot: { signal_state: signal.signal_state, direction: signal.direction,
    composite_alpha_score: snapshot.compositeAlphaScore, risk_filter_strength: snapshot.riskFilterStrength },
  safety: { proposal_only: true, paper_only: true, live_trading: false, withdrawal: false, orders_created: false },
};

const decision = psql(`select public.nexus_record_ict_quant_decision(${ictResultId},'${taskId}'::uuid,
  'ict-quant-paper-cycle',${token}::bigint,'quant-engine-b45-v1',${literal(quantResult)})::text`, true);
const decisionRow = JSON.parse(decision);
if (!['recorded', 'existing'].includes(decisionRow.status)) throw new Error(`DECISION_FAILED:${decision}`);

let proposal = null;
if (decisionRow.decision_status === 'ACCEPTED') {
  const row = psql(`select row_to_json(d)::text from nexus.quant_ict_quant_decisions d where d.id='${decisionRow.decision_id ?? decisionRow.id}'::uuid`, true);
  const raw = JSON.parse(row);
  const sized = sizeAcceptedDecision(raw, config, { current_exposure: 0, filters: publicFilters.filters });
  if (!sized.ok) throw new Error(`RISK_SIZING_FAILED:${sized.reasons.join(',')}`);
  const normalised = normaliseProposalFile(sized.decision, publicFilters.filters);
  if (!normalised.ok) throw new Error(`PAPER_PROPOSAL_REJECTED:${normalised.reasons.join(',')}`);
  proposal = { ...normalised.proposal, marks: [] };
}

const dir = path.resolve(process.env.RADAR_CYCLE_DIR || '/data/data/com.termux/files/usr/tmp/opencode/ict-quant-paper-cycle');
await mkdir(dir, { recursive: true });
if (proposal) await writeFile(path.join(dir, 'decision-proposal.json'), JSON.stringify(proposal, null, 2));
await writeFile(path.join(dir, 'cycle-evidence.json'), JSON.stringify({
  task_id: taskId, symbol, ict_result_id: ictResultId, before_token: Number(beforeToken), claim_token: Number(token),
  data_source: 'public_quant_proxy', tick_size_source: 'binance_usdm_public_exchangeInfo',
  symbol_filters: publicFilters.filters,
  benchmark: { symbol: benchmark.benchmarkSymbol, source: benchmark.source, self_excluded: benchmark.selfExcluded },
  candle_fetch_limit: CANDLE_FETCH_LIMIT,
  signal_state: signal.signal_state, direction: signal.direction, blockers: signal.blockers,
  composite_alpha_score: snapshot.compositeAlphaScore, decision: decisionRow, proposal,
}, null, 2));
psql(`select public.nexus_finish_task('${taskId}'::uuid,'ict-quant-paper-cycle',${token}::bigint,true,'ict_quant_paper_cycle',null)`);

console.log(JSON.stringify({
  verdict: 'PASS', task_id: taskId, symbol, signal_state: signal.signal_state,
  decision_status: decisionRow.decision_status, reasons: decisionRow.reason_codes ?? [],
  paper_proposal: proposal ? { symbol: proposal.symbol, direction: proposal.direction,
    entry: proposal.reference_price, notional: proposal.notional_usd, provenance: proposal.provenance_ref } : null,
  evidence_dir: dir,
}, null, 2));
