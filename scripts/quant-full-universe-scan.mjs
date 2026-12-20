#!/usr/bin/env node
/** Concurrent read-only full-universe gate scan. Real public USD-M data only. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/, '');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE required');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const { buildQuantSignal } = await import(new URL('./supabase/functions/nexus-quant-agent/signal.js', `file://${ROOT}/`).href);
const get = async (endpoint, params = {}) => {
  const q = new URLSearchParams({ path: endpoint, ...params });
  const { stdout } = await run('curl', ['-sS', '--fail', '--max-time', '20', `${BASE}?${q}`],
    { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
  return JSON.parse(stdout);
};
const inventory = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/quant/binance-universe-inventory-20261220.json'), 'utf8'));
const symbols = inventory.eligible_symbols;
const rules = Object.fromEntries(inventory.eligible_rules.map((r) => [r.symbol, r]));
const interval = '1h', intervalMs = 3_600_000, tf = 'H1';
const bench = await get('/fapi/v1/klines', { symbol: 'BTCUSDT', interval, limit: '300' });
const benchCandles = bench.map((r) => ({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[6] }));
const results = [];
let cursor = 0;
const worker = async () => {
  while (cursor < symbols.length) {
    const symbol = symbols[cursor++];
    try {
      const [kl, ticker, depth] = await Promise.all([
        get('/fapi/v1/klines', { symbol, interval, limit: '300' }),
        get('/fapi/v1/ticker/bookTicker', { symbol }),
        get('/fapi/v1/depth', { symbol, limit: '100' }),
      ]);
      const candles = kl.map((r) => ({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[6] }));
      if (candles.length < 160) throw new Error('INSUFFICIENT_CANDLES');
      const orderBook = { bids: (depth.bids || []).map((l) => ({ price: +l[0], qty: +l[1] })),
        asks: (depth.asks || []).map((l) => ({ price: +l[0], qty: +l[1] })) };
      const engine = createDefaultEngine();
      for (let i = 140; i < candles.length; i++) engine.evaluateAll({ symbol, timeframe: tf,
        candles: candles.slice(0, i), benchmarkCandles: benchCandles.slice(0, i),
        peerCandles: { BTCUSDT: benchCandles.slice(0, i) }, ticker, orderBook, now: candles[i - 1].closeTime });
      const snapshot = engine.evaluateAll({ symbol, timeframe: tf, candles, benchmarkCandles: benchCandles,
        peerCandles: { BTCUSDT: benchCandles }, ticker, orderBook, now: Date.now() });
      const signal = buildQuantSignal({ snapshot, candles, ticker, now: Date.now(), intervalMs,
        tickSize: rules[symbol]?.tickSize });
      results.push({ symbol, signal_state: signal.signal_state,
        composite_alpha_score: signal.composite_alpha_score, risk_filter_strength: signal.risk_filter_strength,
        blockers: signal.blockers, reason_codes: signal.reason_codes ?? [],
        closed_at: new Date(candles.at(-1).closeTime).toISOString() });
    } catch (e) {
      results.push({ symbol, signal_state: 'EVIDENCE_FAILED', reason: String(e.message || e).slice(0, 200) });
    }
  }
};
await Promise.all(Array.from({ length: 12 }, worker));
const failed = {};
for (const r of results) for (const b of r.blockers || []) failed[b] = (failed[b] || 0) + 1;
const evidence = { generated_at: new Date().toISOString(), source: 'real public USD-M via allowlisted Hostless proxy',
  universe_size: symbols.length, timeframe: tf, thresholds: { composite: 0.65, risk: 0.6 },
  qualifying_signals: results.filter((r) => r.signal_state === 'SIGNAL_READY').length,
  blocker_counts: failed, evidence_failed: results.filter((r) => r.signal_state === 'EVIDENCE_FAILED').length,
  results };
const out = path.join(ROOT, 'docs/quant/quant-gate-full-universe-20261220.json');
fs.writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ universe_size: symbols.length, qualifying_signals: evidence.qualifying_signals,
  blocker_counts: failed, evidence_failed: evidence.evidence_failed }, null, 2));
