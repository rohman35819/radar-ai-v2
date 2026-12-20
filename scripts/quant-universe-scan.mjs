#!/usr/bin/env node
/**
 * Resumable, checkpointed full USDT-M Quant gate scan. Real public data only.
 * One invocation processes at most RADAR_SCAN_BATCH_SIZE symbols (default 25).
 * Re-run until every eligible symbol has a terminal result.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/, '');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE required');
const BATCH_SIZE = Math.max(1, Math.min(100, Number(process.env.RADAR_SCAN_BATCH_SIZE || 25)));
const CHECKPOINT = path.join(ROOT, 'docs/quant/universe-scan-checkpoint.json');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const { buildQuantSignal } = await import(new URL('./supabase/functions/nexus-quant-agent/signal.js', `file://${ROOT}/`).href);
const engineVersion = 'quant-engine-checkpoint-20261221';
const thresholds = { composite: 0.65, risk: 0.6 };

const REQ_TIMEOUT = Math.max(5, Math.min(30, Number(process.env.RADAR_SCAN_REQUEST_TIMEOUT || 10)));
const get = async (endpoint, params = {}, timeout = REQ_TIMEOUT) => {
  const q = new URLSearchParams({ path: endpoint, ...params });
  const { stdout } = await run('curl', ['-sS', '--fail', '--max-time', String(timeout), `${BASE}?${q}`],
    { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
  return JSON.parse(stdout);
};
const inventory = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/quant/binance-universe-inventory-20261220.json'), 'utf8'));
const symbols = inventory.eligible_symbols;
const rules = Object.fromEntries(inventory.eligible_rules.map((r) => [r.symbol, r]));
const tf = 'H1', interval = '1h', intervalMs = 3_600_000, DEPTH = process.env.RADAR_SCAN_DEPTH || '50';

let cp = { version: 1, created_at: new Date().toISOString(), updated_at: null,
  timeframe: tf, thresholds, engine_version: engineVersion, universe_size: symbols.length,
  batch_size: BATCH_SIZE, batches: [], terminal: {}, last_batch_id: null };
if (fs.existsSync(CHECKPOINT)) {
  const loaded = JSON.parse(fs.readFileSync(CHECKPOINT, 'utf8'));
  if (loaded.version === 1 && loaded.timeframe === tf && loaded.universe_size === symbols.length
    && JSON.stringify(loaded.thresholds) === JSON.stringify(thresholds)) cp = loaded;
  else throw new Error('CHECKPOINT_INCOMPATIBLE');
}
const save = () => {
  cp.updated_at = new Date().toISOString();
  fs.writeFileSync(CHECKPOINT, `${JSON.stringify(cp, null, 2)}\n`);
};
const benchRaw = await get('/fapi/v1/klines', { symbol: 'BTCUSDT', interval, limit: '300' });
const bench = benchRaw.map((r) => ({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[6] })).filter((c) => c.closeTime < Date.now());

const pending = symbols.filter((s) => !cp.terminal[s]);
const batch = pending.slice(0, BATCH_SIZE);
const batchId = `h1-${new Date().toISOString().replace(/[:.]/g, '-')}-${batch.length}`;
const started = Date.now();
const results = [];
let cursor = 0;
const worker = async () => {
  while (cursor < batch.length) {
    const symbol = batch[cursor++];
    const t0 = Date.now();
    try {
      const [kl, ticker, depth] = await Promise.all([
        get('/fapi/v1/klines', { symbol, interval, limit: '300' }),
        get('/fapi/v1/ticker/bookTicker', { symbol }),
        get('/fapi/v1/depth', { symbol, limit: DEPTH }),
      ]);
      const candles = kl.map((r) => ({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[6] }));
      const closed = candles.filter((c) => c.closeTime < Date.now());
      if (closed.length < 160) throw new Error('INSUFFICIENT_CLOSED_CANDLES');
      if (candles.length < 160) throw new Error('INSUFFICIENT_CANDLES');
      const orderBook = { bids: (depth.bids || []).map((l) => ({ price: +l[0], qty: +l[1] })),
        asks: (depth.asks || []).map((l) => ({ price: +l[0], qty: +l[1] })) };
      const eng = createDefaultEngine();
      for (let i = 140; i < closed.length; i++) eng.evaluateAll({ symbol, timeframe: tf,
        candles: closed.slice(0, i), benchmarkCandles: bench.slice(0, i),
        peerCandles: { BTCUSDT: bench.slice(0, i) }, ticker, orderBook, now: closed[i - 1].closeTime });
      const now = Date.now();
      const snap = eng.evaluateAll({ symbol, timeframe: tf, candles: closed,
        benchmarkCandles: bench, peerCandles: { BTCUSDT: bench }, ticker, orderBook, now });
      const signal = buildQuantSignal({ snapshot: snap, candles: closed, ticker, now, intervalMs, tickSize: rules[symbol]?.tickSize });
      const gates = Object.fromEntries((signal.gate_reasons || []).map((g) => [g.code, g.passed]));
      const ready = signal.signal_state === 'SIGNAL_READY';
      const rec = { batch_id: batchId, symbol, timeframe: tf, terminal_status: ready ? 'PASS' : 'REJECTED',
        signal_state: signal.signal_state, composite_alpha_score: signal.composite_alpha_score,
        risk_filter_strength: signal.risk_filter_strength, blockers: signal.blockers || [],
        reason_codes: signal.reason_codes || [], gates,
        market_context: { price: closed.at(-1).close, closed_at: new Date(closed.at(-1).closeTime).toISOString(),
          data_freshness_ms: now - candles.at(-1).closeTime, tick_size: rules[symbol]?.tickSize,
          depth_limit: DEPTH, benchmark: 'BTCUSDT', ticker_time: ticker?.time ?? null },
        closed_at: new Date(closed.at(-1).closeTime).toISOString(), evaluated_at: new Date(now).toISOString(),
        duration_ms: Date.now() - t0, error_code: null, engine_version: engineVersion, thresholds };
      results.push(rec);
    } catch (e) {
      results.push({ batch_id: batchId, symbol, timeframe: tf, terminal_status: 'ERROR', signal_state: 'EVIDENCE_FAILED',
        composite_alpha_score: null, risk_filter_strength: null, blockers: [], reason_codes: [], gates: {},
        market_context: {}, closed_at: null, evaluated_at: new Date().toISOString(),
        duration_ms: Date.now() - t0, error_code: String(e.message || e).slice(0, 200),
        engine_version: engineVersion, thresholds });
    }
    const final = results[results.length - 1];
    cp.terminal[symbol] = final;
    save(); // durable after every symbol, so a timeout never loses completed work
  }
};
await Promise.all(Array.from({ length: Math.min(12, batch.length || 1) }, worker));
const batchSummary = { batch_id: batchId, started_at: new Date(started).toISOString(),
  finished_at: new Date().toISOString(), duration_ms: Date.now() - started,
  processed: results.length,
  pass: results.filter((r) => r.terminal_status === 'PASS').length,
  rejected: results.filter((r) => r.terminal_status === 'REJECTED').length,
  errors: results.filter((r) => r.terminal_status === 'ERROR').length,
  error_codes: [...new Set(results.filter((r) => r.error_code).map((r) => r.error_code))],
  data_freshness_max_ms: Math.max(0, ...results.map((r) => r.market_context?.data_freshness_ms || 0)) };
cp.batches.push(batchSummary);
cp.last_batch_id = batchId;
save();
const completed = Object.keys(cp.terminal).length;
console.log(JSON.stringify({ batch: batchSummary, completed, remaining: symbols.length - completed,
  checkpoint: path.relative(ROOT, CHECKPOINT) }, null, 2));
