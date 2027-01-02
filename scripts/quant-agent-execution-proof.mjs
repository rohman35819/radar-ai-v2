#!/usr/bin/env node
/**
 * Opt-in READ-ONLY public-market proof for quant.analyze (BTC M5).
 *
 * Executes the exact shared candle/fetch/engine/signal/worker-output chain using
 * the public allowlisted Hostless proxy. No credentials, no private account,
 * no order/withdrawal path, no production database access.
 */

import { createDefaultEngine, TIMEFRAME_META } from '../supabase/functions/nexus-quant-agent/quant/quantEngine.ts';
import { resolveFuturesSource, futuresUrl } from '../supabase/functions/nexus-quant-agent/quant/futures-source.mts';
import { fetchJson, parseCandles, parseOrderBook, parseTicker } from '../supabase/functions/nexus-quant-agent/quant/futures-fetch.ts';
import { buildQuantSignal } from '../supabase/functions/nexus-quant-agent/signal.js';
import { formatQuantOutput } from '../supabase/functions/nexus-agent-runtime/quant-output.js';

const symbol = process.argv[2] || 'BTCUSDT';
const timeframe = process.argv[3] || 'M5';
const intervalMs = ({ '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000, '1d': 86400000 })[TIMEFRAME_META[timeframe].binanceInterval];
const source = resolveFuturesSource({
  RADAR_BINANCE_FUTURES_BASE: process.env.RADAR_BINANCE_FUTURES_BASE || 'https://radar-ai-v2.hostless.app/api/quant/binance',
  RADAR_BINANCE_FUTURES_MODE: process.env.RADAR_BINANCE_FUTURES_MODE || 'proxy',
});
const klineParams = { interval: TIMEFRAME_META[timeframe].binanceInterval, limit: '250' };
const now = Date.now();

const [btcRaw, ethRaw, targetRaw, tickerRaw, depthRaw] = await Promise.all([
  fetchJson(futuresUrl(source, '/fapi/v1/klines', { ...klineParams, symbol: 'BTCUSDT' }), '/fapi/v1/klines'),
  fetchJson(futuresUrl(source, '/fapi/v1/klines', { ...klineParams, symbol: 'ETHUSDT' }), '/fapi/v1/klines'),
  symbol === 'BTCUSDT' ? null : fetchJson(futuresUrl(source, '/fapi/v1/klines', { ...klineParams, symbol }), '/fapi/v1/klines'),
  fetchJson(futuresUrl(source, '/fapi/v1/ticker/bookTicker', { symbol }), '/fapi/v1/ticker/bookTicker'),
  fetchJson(futuresUrl(source, '/fapi/v1/depth', { symbol, limit: '100' }), '/fapi/v1/depth'),
]);

const btc = parseCandles(btcRaw, intervalMs, now);
const eth = parseCandles(ethRaw, intervalMs, now);
const candles = symbol === 'BTCUSDT' ? btc : symbol === 'ETHUSDT' ? eth : parseCandles(targetRaw, intervalMs, now);
const ticker = parseTicker(tickerRaw, symbol);
const orderBook = parseOrderBook(depthRaw);
const warmupBars = 20;
const engine = createDefaultEngine();
for (let index = candles.length - warmupBars - 1; index < candles.length - 1; index += 1) {
  const historicalNow = candles[index].openTime + intervalMs;
  engine.evaluateAll({
    symbol, timeframe, candles: candles.slice(0, index + 1), benchmarkCandles: btc.slice(0, index + 1),
    peerCandles: { BTCUSDT: btc.slice(0, index + 1), ETHUSDT: eth.slice(0, index + 1) },
    ticker: null, orderBook: null, now: historicalNow,
  });
}
const snapshot = engine.evaluateAll({
  symbol, timeframe, candles, benchmarkCandles: btc,
  peerCandles: { BTCUSDT: btc, ETHUSDT: eth }, ticker, orderBook, now,
});
const signal = buildQuantSignal({
  snapshot, candles, ticker, now, intervalMs, warmupBars,
  signalThreshold: 0.65, minimumRiskFilter: 0.6, atrMultiplier: 1.8, stopLossPct: 0.015,
});
const result = {
  schema_version: 'quant-agent-result.v1', status: 'analysis_complete', symbol, timeframe, as_of: signal.as_of,
  source: 'binance-usdm-public-rest',
  engine: {
    formula_count: snapshot.formulas.length,
    evaluated_count: snapshot.formulas.filter((f) => f.raw !== null).length,
    history_ready_count: signal.formula_quality.history_ready_count,
    warmup_bars: warmupBars,
  },
  snapshot: {
    signal_state: signal.signal_state, direction: signal.direction,
    composite_alpha_score: signal.composite_alpha_score, risk_filter_strength: signal.risk_filter_strength,
    trade_plan: signal.trade_plan, blockers: signal.blockers, market_quality: signal.market_quality,
  },
  safety: signal.safety,
};
console.log(formatQuantOutput(result, { symbol, timeframe }));
