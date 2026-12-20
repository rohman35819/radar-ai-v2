#!/usr/bin/env node
/**
 * Read-only Quant gate evidence from real public Binance USD-M data.
 *
 * Uses the allowlisted Hostless public proxy (no credentials, no order path).
 * Every combination is warmed on real closed candles and evaluated once on the
 * latest closed bar with REAL ticker, depth and exchangeInfo tick size. No signal
 * is fabricated and no threshold is changed. Output is a verifiable evidence JSON.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/, '');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE is required (https)');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const { buildQuantSignal } = await import(new URL('./supabase/functions/nexus-quant-agent/signal.js', `file://${ROOT}/`).href);

function get(endpoint, params = {}) {
  const q = new URLSearchParams({ path: endpoint, ...params });
  const text = execFileSync('curl', ['-sS', '--fail', '--max-time', '25', '-H', 'accept: application/json', `${BASE}?${q}`],
    { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
  return JSON.parse(text);
}
function klines(symbol, interval) {
  const rows = get('/fapi/v1/klines', { symbol, interval, limit: '300' });
  if (!Array.isArray(rows)) throw new Error(`KLINES_INVALID:${symbol}:${interval}`);
  return rows.map((r) => ({ openTime: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
    low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]), closeTime: Number(r[6]) }))
    .filter((c) => c.closeTime < Date.now() && c.openTime > 0);
}
function tickSize(info, symbol) {
  const row = (info.symbols || []).find((s) => s.symbol === symbol);
  const filter = (row?.filters || []).find((f) => f.filterType === 'PRICE_FILTER');
  return typeof filter?.tickSize === 'string' ? filter.tickSize : null;
}

const SYMBOLS = process.env.RADAR_QUANT_SYMBOLS
  ? process.env.RADAR_QUANT_SYMBOLS.split(',').map((x) => x.trim()).filter(Boolean)
  : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT'];
const ALL_TFS = { M5: ['M5', '5m', 300_000], M15: ['M15', '15m', 900_000],
  M30: ['M30', '30m', 1_800_000], H1: ['H1', '1h', 3_600_000], H4: ['H4', '4h', 14_400_000] };
const TFS = process.env.RADAR_QUANT_TIMEFRAMES
  ? process.env.RADAR_QUANT_TIMEFRAMES.split(',').map((x) => x.trim()).filter((x) => ALL_TFS[x]).map((x) => ALL_TFS[x])
  : Object.values(ALL_TFS);
const DEPTH_LIMIT = '50'; // current proxy allowlist max; 100 probe recorded separately.
const depthProbe = { limit_50: null, limit_100: null };
try { get('/fapi/v1/depth', { symbol: 'BTCUSDT', limit: DEPTH_LIMIT }); depthProbe.limit_50 = 'HTTP_200'; } catch { depthProbe.limit_50 = 'FAILED'; }
try { get('/fapi/v1/depth', { symbol: 'BTCUSDT', limit: '100' }); depthProbe.limit_100 = 'HTTP_200'; } catch (e) { depthProbe.limit_100 = String(e.message || e).includes('400') ? 'HTTP_400' : 'FAILED'; }

const btcDaily = klines('BTCUSDT', '1d');
const results = [];
for (const [tf, interval, intervalMs] of TFS) {
  const btc = klines('BTCUSDT', interval);
  const eth = klines('ETHUSDT', interval);
  for (const symbol of SYMBOLS) {
    try {
      const candles = klines(symbol, interval);
      if (candles.length < 160) throw new Error('INSUFFICIENT_CANDLES');
      const benchSymbol = symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT';
      const benchmark = benchSymbol === 'ETHUSDT' ? eth : btc;
      if (benchmark.length < 160) throw new Error('INSUFFICIENT_BENCHMARK');
      const ticker = get('/fapi/v1/ticker/bookTicker', { symbol });
      const depthRaw = get('/fapi/v1/depth', { symbol, limit: DEPTH_LIMIT });
      const orderBook = { bids: (depthRaw.bids || []).slice(0, 100).map((l) => ({ price: Number(l[0]), qty: Number(l[1]) })),
        asks: (depthRaw.asks || []).slice(0, 100).map((l) => ({ price: Number(l[0]), qty: Number(l[1]) })) };
      const info = get('/fapi/v1/exchangeInfo', { symbol });
      const tick = tickSize(info, symbol);
      if (!tick) throw new Error('TICK_SIZE_UNAVAILABLE');
      const engine = createDefaultEngine();
      for (let i = 140; i < candles.length; i++) {
        engine.evaluateAll({ symbol, timeframe: tf, candles: candles.slice(0, i),
          benchmarkCandles: benchmark.slice(0, i),
          peerCandles: { [benchSymbol]: benchmark.slice(0, i) },
          ticker, orderBook, now: candles[i - 1].closeTime });
      }
      const now = Date.now();
      const snapshot = engine.evaluateAll({ symbol, timeframe: tf, candles,
        benchmarkCandles: benchmark.slice(0, candles.length),
        peerCandles: { [benchSymbol]: benchmark.slice(0, candles.length) },
        ticker, orderBook, now });
      const signal = buildQuantSignal({ snapshot, candles, ticker, now, intervalMs, tickSize: tick });
      const gates = Object.fromEntries((signal.gate_reasons || []).map((g) => [g.code, g.passed]));
      results.push({
        symbol, timeframe: tf, closed_at: new Date(candles.at(-1).closeTime).toISOString(),
        evaluated_at: new Date(now).toISOString(), price: candles.at(-1).close,
        benchmark: benchSymbol, depth_limit: DEPTH_LIMIT, tick_size: tick,
        signal_state: signal.signal_state, composite_alpha_score: signal.composite_alpha_score,
        risk_filter_strength: signal.risk_filter_strength,
        direction: signal.direction, blockers: signal.blockers,
        formula_quality: signal.formula_quality, market_quality: signal.market_quality,
        gates, trade_plan_present: Boolean(signal.trade_plan),
      });
    } catch (error) {
      results.push({ symbol, timeframe: tf, status: 'EVIDENCE_FAILED',
        reason: error instanceof Error ? error.message : String(error) });
    }
  }
}

const failedGates = {};
for (const row of results) {
  for (const [code, passed] of Object.entries(row.gates || {})) {
    if (!passed) failedGates[code] = (failedGates[code] || 0) + 1;
  }
}
const evidence = {
  generated_at: new Date().toISOString(),
  source: 'allowlisted Hostless /api/quant/binance forwarding public Binance USD-M endpoints',
  base_configured_via_env: true, thresholds: { composite: 0.65, risk: 0.6 },
  depth_probe: depthProbe, combinations: results.length,
  qualifying_signals: results.filter((r) => r.signal_state === 'SIGNAL_READY').length,
  failed_gate_counts: failedGates, results,
};
const outDir = path.join(ROOT, 'docs/quant');
fs.mkdirSync(outDir, { recursive: true });
const outFile = process.env.RADAR_QUANT_EVIDENCE_OUT || 'quant-gate-evidence-20261218.json';
fs.writeFileSync(path.join(outDir, outFile), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ combinations: evidence.combinations,
  qualifying_signals: evidence.qualifying_signals, failed_gate_counts: failedGates,
  depth_probe: depthProbe }, null, 2));
