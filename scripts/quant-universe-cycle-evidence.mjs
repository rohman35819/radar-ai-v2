#!/usr/bin/env node
/**
 * Bounded, disposable-only proof of one Binance USD-M universe scan cycle.
 *
 * Uses PUBLIC Binance REST data only. Writes exclusively to the PostgreSQL
 * instance supplied through RADAR_TEST_PG_URL; localhost + a *test* database
 * name are mandatory so this script can never touch a production database.
 */
import { execFileSync } from 'node:child_process';
import { selectUsdmPerpetualUniverse } from '../supabase/functions/nexus-quant-agent/universe.js';
import { ICT_TIMEFRAMES, parseBinanceKlines, detectIctSetup } from '../supabase/functions/nexus-quant-agent/ict.js';

const connection = process.env.RADAR_TEST_PG_URL || '';
if (!connection) throw new Error('RADAR_TEST_PG_URL is required (disposable test database only)');
// Optional read-only public proxy for restricted networks. It serves the same
// Binance USDM klines through the project's existing allowlisted proxy. The
// evidence output labels the changed universe source explicitly.
const PROXY_BASE = process.env.RADAR_TEST_BINANCE_PROXY || '';
let target;
try {
  target = new URL(connection);
} catch {
  throw new Error('RADAR_TEST_PG_URL must be a PostgreSQL connection URI');
}
if (!['localhost', '127.0.0.1'].includes(target.hostname)
  || !/test/i.test(target.pathname.replace(/^\//, ''))) {
  throw new Error('refusing non-disposable database');
}

const psql = (sql, tuplesOnly = false) => execFileSync('psql', [
  connection, '-X', '-q', '-v', 'ON_ERROR_STOP=1',
  ...(tuplesOnly ? ['-A', '-t'] : []), '-c', sql,
], { encoding: 'utf8' }).trim();
const literal = (value) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

const fetchJson = async (url) => {
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`BINANCE_HTTP_${response.status}`);
  return response.json();
};

const now = Date.now();
const proxyMode = PROXY_BASE.length > 0;
let candidates;
if (proxyMode) {
  // The futures proxy allowlist is fixed and does not expose 24h volume. Use
  // real public spot tickers for the volume figure and label the mixed source
  // explicitly; never claim futures-only volume selection in this mode.
  const allowed = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT'];
  const tickers = await fetchJson('https://data-api.binance.vision/api/v3/ticker/24hr');
  const bySymbol = new Map(tickers
    .filter((ticker) => allowed.includes(ticker.symbol))
    .map((ticker) => [ticker.symbol, Number(ticker.quoteVolume)]));
  candidates = allowed
    .filter((symbol) => Number.isFinite(bySymbol.get(symbol)) && bySymbol.get(symbol) >= 5_000_000)
    .map((symbol) => ({ symbol, quoteVolumeUsd: bySymbol.get(symbol) }))
    .sort((left, right) => right.quoteVolumeUsd - left.quoteVolumeUsd || left.symbol.localeCompare(right.symbol))
    .map((item, index) => ({ ...item, rank: index + 1 }));
} else {
  const [exchangeInfo, tickers] = await Promise.all([
    fetchJson('https://fapi.binance.com/fapi/v1/exchangeInfo'),
    fetchJson('https://fapi.binance.com/fapi/v1/ticker/24hr'),
  ]);
  candidates = selectUsdmPerpetualUniverse({ exchangeInfo, tickers, maxSymbols: 5, minQuoteVolumeUsd: 5_000_000 })
    .map((item, index) => ({ ...item, rank: index + 1 }));
}
if (candidates.length !== 5) throw new Error('BINANCE_UNIVERSE_INCOMPLETE');

const interval = ICT_TIMEFRAMES.M5.interval;
const klinesUrl = (symbol) => proxyMode
  ? `${PROXY_BASE.replace(/\/$/, '')}/api/quant/binance?path=${encodeURIComponent('/fapi/v1/klines')}&symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=120`
  : `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=120`;
const firstCandles = parseBinanceKlines(await fetchJson(klinesUrl(candidates[0].symbol)));
const lastClosed = [...firstCandles].reverse().find((candle) => candle.closeTime < now);
if (!lastClosed) throw new Error('NO_CLOSED_CANDLE');
const closedBarOpen = new Date(lastClosed.openTime).toISOString();
const scannedAt = new Date(now).toISOString();

const results = [];
for (const candidate of candidates) {
  try {
    const candles = parseBinanceKlines(await fetchJson(klinesUrl(candidate.symbol)));
    const scheduled = candles.find((candle) => candle.openTime === lastClosed.openTime);
    const complete = candles.filter((candle) => candle.openTime <= lastClosed.openTime);
    if (!scheduled || scheduled.closeTime >= now || complete.length < 30) {
      results.push({ symbol: candidate.symbol, status: 'STALE', bias: 'NEUTRAL', confluenceScore: 0,
        setupTypes: [], lastPrice: null, closedCandleAt: null,
        details: { reason: scheduled ? 'SCHEDULED_CANDLE_NOT_CLOSED' : 'SCHEDULED_CANDLE_NOT_FOUND' } });
      continue;
    }
    const detected = detectIctSetup({ candles: complete, timeframe: 'M5', now });
    results.push({ symbol: candidate.symbol, status: detected.status, bias: detected.bias,
      confluenceScore: detected.confluenceScore, setupTypes: detected.setupTypes,
      lastPrice: detected.lastPrice ?? null, closedCandleAt: detected.closedCandleAt ?? null,
      details: detected });
  } catch {
    results.push({ symbol: candidate.symbol, status: 'FAILED', bias: 'NEUTRAL', confluenceScore: 0,
      setupTypes: [], lastPrice: null, closedCandleAt: null, details: { reason: 'KLINES_FETCH_FAILED' } });
  }
}

// Disposable database setup: release seeded fixtures, allocate the single worker slot.
psql(`update nexus.tasks set status='succeeded',lease_owner=null,lease_expires_at=null
  where status in ('queued','claimed','running')`);
psql(`delete from nexus.quant_ict_scans`);
psql(`delete from nexus.tasks where requested_by='system:ict-scanner' and task_type='quant.universe_scan'`);
psql(`select public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
  'quant-cycle-evidence','bounded disposable universe scan cycle')`);
psql(`update nexus.quant_ict_schedule_config set enabled=(timeframe='M5'), universe_offset=0`);
const enqueued = JSON.parse(psql(`select public.nexus_enqueue_due_ict_scan_tasks('${scannedAt}'::timestamptz)::text`, true));
if (enqueued.enqueued !== 1) throw new Error(`SCHEDULER_DID_NOT_ENQUEUE: ${JSON.stringify(enqueued)}`);
psql(`update nexus.tasks set available_at=clock_timestamp(), deadline_at=clock_timestamp()+interval '15 minutes'
  where requested_by='system:ict-scanner' and task_type='quant.universe_scan' and status='queued'`);
const task = psql(`select id::text||'|'||fencing_token::text from nexus.tasks
  where requested_by='system:ict-scanner' and task_type='quant.universe_scan' and status='queued'
  order by created_at desc limit 1`, true);
const [taskId, fencingToken] = task.split('|');
if (!taskId || !/^\d+$/.test(fencingToken)) throw new Error('TASK_NOT_CLAIMABLE');
const claim = psql(`select public.nexus_claim_task('quant-cycle-evidence',90)::text`, true);
if (!claim) throw new Error('CLAIM_FAILED');
const currentToken = psql(`select fencing_token::text||'|'||status from nexus.tasks where id='${taskId}'::uuid`, true);
const [tokenAfterClaim, statusAfterClaim] = currentToken.split('|');
if (statusAfterClaim !== 'claimed' || !/^\d+$/.test(tokenAfterClaim)) {
  throw new Error(`CLAIMED_TASK_INVALID: ${currentToken}`);
}
const started = psql(`select public.nexus_start_task('${taskId}'::uuid,'quant-cycle-evidence',${tokenAfterClaim}::bigint,90)`, true);
if (started !== 't') throw new Error(`START_FAILED: ${started}`);

const scanId = psql(`select public.nexus_store_ict_universe_scan(
  '${taskId}'::uuid,'quant-cycle-evidence',${tokenAfterClaim}::bigint,'M5',
  ${literal(candidates)},${literal(results)},'${scannedAt}'::timestamptz,
  ${literal({ exchange: 'binance_usdm', source: proxyMode ? 'public_quant_proxy_klines_spot_volume' : 'public_rest',
    universe_selection: proxyMode ? 'proxy_allowlist_ranked_by_spot_24h_quote_volume' : 'quote_volume_top5',
    volume_window: '24h',
    min_quote_volume_usd: proxyMode ? null : 5000000, universe_limit: 5, timeframe: 'M5', interval,
    kline_limit: 120, universe_offset: 0, closed_bar_open: closedBarOpen })})::text`, true);
const read = JSON.parse(psql(`select public.nexus_get_quant_ict_scanner('M5',500)::text`, true));
const counts = psql(`select (select count(*) from nexus.quant_ict_scans)||'/'||
  (select count(*) from nexus.quant_ict_scan_candidates)||'/'||
  (select count(*) from nexus.quant_ict_scan_results)`, true);
const [scanCount, candidateCount, resultCount] = counts.split('/').map(Number);
if (read.scan_id !== scanId || read.candidate_count !== 5 || !Array.isArray(read.results)
  || read.results.length !== 5 || candidateCount < 5 || resultCount < 5 || scanCount < 1) {
  throw new Error(`PERSISTED_CYCLE_INVALID: ${JSON.stringify({ scanId, read, counts })}`);
}
const persistedSymbols = psql(`select string_agg(symbol,',' order by rank) from nexus.quant_ict_scan_candidates
  where scan_id='${scanId}'::uuid`, true);

console.log(JSON.stringify({
  verdict: 'PASS', task_type: 'quant.universe_scan', task_id: taskId, scan_id: scanId,
  scanned_at: scannedAt, closed_bar_open: closedBarOpen, timeframe: 'M5',
  exchange: 'binance_usdm', data_source: proxyMode ? 'public_quant_proxy_klines_spot_volume' : 'public_rest',
  selection_rule: proxyMode
    ? 'PROXY_FUTURES_KLINES + PUBLIC_SPOT_24H_QUOTE_VOLUME top 5 (mixed source, explicitly labelled)'
    : 'TRADING USDT-M perpetual, quoteVolume>=5,000,000 USD/24h, top 5 by quote volume',
  candidate_count: candidates.length, candidates,
  statuses: results.map(({ symbol, status, confluenceScore, details }) => ({ symbol, status, confluenceScore, reason: details?.reason ?? null })),
  persisted: { scans: scanCount, candidates: candidateCount, results: resultCount, symbols: persistedSymbols },
  readback: { candidate_count: read.candidate_count, signal_count: read.signal_count, results: read.results.length },
  enqueued,
}, null, 2));
