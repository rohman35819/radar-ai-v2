'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch47.ts'),
  ]);
  return { engine, batch };
}

const BASE = 1_700_000_000_000;
const INTERVAL = 300_000;
const COUNT = 180;

function noise(seed, count = COUNT) {
  let state = seed >>> 0;
  return Array.from({ length: count }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.002;
  });
}

function candlesFromReturns(returns, scale = 100, volume = 1000) {
  let level = Math.log(scale);
  const closes = [scale];
  for (const value of returns) { level += value; closes.push(Math.exp(level)); }
  return closes.map((close, index) => ({
    openTime: BASE + index * INTERVAL,
    open: index ? closes[index - 1] : close,
    high: close * 1.0002, low: close * 0.9998, close, volume,
  }));
}

function pairContext(target, peers, now = BASE + (COUNT + 1) * INTERVAL) {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', candles: target,
    benchmarkCandles: peers[0] || [], peerCandles: { ...peers },
    ticker: null, orderBook: null, now,
  };
}

function evaluate(batch, context, id) {
  const result = batch.evaluateById
    ? batch.evaluateById(context, id)
    : null;
  return result;
}

function isolatedEvaluate(engine, batch, context, id) {
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch47Formulas(isolated);
  return isolated.evaluateAll(context).formulas.find((item) => item.id === id);
}

test('Batch47 registers three distinct contract-backed formulas', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH47_FORMULA_IDS], [
    'kalman_filter_dynamic_hedge_ratio_sizing',
    'distance_method_pair_selection_signal',
    'square_root_impact_law_sizing',
  ]);
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 197);
  assert.equal(new Set(ids).size, 197);
  for (const id of batch.BATCH47_FORMULA_IDS) assert.ok(ids.includes(id));
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch47Formulas(isolated);
  const roles = isolated.listFormulas().map((item) => item.role);
  assert.deepEqual(roles, ['SIZING', 'SIGNAL', 'SIZING']);
});

test('Kalman dynamic hedge ratio is bounded, deterministic and scale invariant', async () => {
  const { engine, batch } = await modules();
  const common = noise(11);
  const target = candlesFromReturns(common.map((value, i) => value + noise(21, COUNT)[i] * 0.2));
  const peer = candlesFromReturns(common, 50);
  const context = pairContext(target, { ETHUSDT: peer });
  const first = isolatedEvaluate(engine, batch, context, 'kalman_filter_dynamic_hedge_ratio_sizing');
  const repeat = isolatedEvaluate(engine, batch, context, 'kalman_filter_dynamic_hedge_ratio_sizing');
  const scaled = isolatedEvaluate(engine, batch, pairContext(
    target.map((candle) => ({ ...candle, close: candle.close * 9, open: candle.open * 9, high: candle.high * 9, low: candle.low * 9 })),
    { ETHUSDT: peer.map((candle) => ({ ...candle, close: candle.close * 3, open: candle.open * 3, high: candle.high * 3, low: candle.low * 3 })) },
  ), 'kalman_filter_dynamic_hedge_ratio_sizing');
  assert.equal(first.role, 'SIZING');
  assert.ok(first.raw !== null && first.raw >= 0 && first.raw <= 1);
  assert.equal(first.raw, repeat.raw);
  assert.ok(Math.abs((first.raw ?? 0) - (scaled.raw ?? 0)) < 1e-9);
});

test('Kalman hedge ratio fails closed on flat, short, misaligned and future pair data', async () => {
  const { engine, batch } = await modules();
  const peer = candlesFromReturns(noise(11));
  const id = 'kalman_filter_dynamic_hedge_ratio_sizing';
  assert.equal(isolatedEvaluate(engine, batch, pairContext(candlesFromReturns(noise(11, 60)), { ETHUSDT: peer.slice(0, 60) }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, pairContext(candlesFromReturns(Array(COUNT).fill(0)), { ETHUSDT: peer }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, pairContext(candlesFromReturns(noise(21)), {}), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, pairContext(candlesFromReturns(noise(21)), { ETHUSDT: peer.map((candle, i) => i === 30 ? { ...candle, openTime: candle.openTime + 1 } : candle) }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, pairContext(candlesFromReturns(noise(21)), { ETHUSDT: peer }, BASE + 2 * INTERVAL), id)?.raw, null);
});

test('Distance method selects a clearly nearest peer and returns bounded divergence', async () => {
  const { engine, batch } = await modules();
  const common = noise(31);
  const target = candlesFromReturns(common.map((value, i) => value + noise(41, COUNT)[i] * 0.05));
  const near = candlesFromReturns(common, 50);
  const far = candlesFromReturns(noise(77), 250);
  const context = pairContext(target, { ETHUSDT: near, SOLUSDT: far });
  const result = isolatedEvaluate(engine, batch, context, 'distance_method_pair_selection_signal');
  assert.equal(result.role, 'SIGNAL');
  assert.ok(result.raw !== null && result.raw >= -1 && result.raw <= 1);
  assert.ok(Number.isFinite(result.normalized));
});

test('Distance method fails closed when the nearest peer is ambiguous or data is malformed', async () => {
  const { engine, batch } = await modules();
  const common = noise(31);
  const target = candlesFromReturns(common);
  const twinA = candlesFromReturns(common, 50);
  const twinB = candlesFromReturns(common, 70);
  const id = 'distance_method_pair_selection_signal';
  assert.equal(isolatedEvaluate(engine, batch, pairContext(target, { ETHUSDT: twinA, SOLUSDT: twinB }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, pairContext(target, { ETHUSDT: twinA }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, pairContext(target, { ETHUSDT: twinA.slice(0, 60), SOLUSDT: twinB.slice(0, 60) }), id)?.raw, null);
});

function tradesFor(candles, now) {
  let id = 1;
  const trades = [];
  for (let index = candles.length - 36; index < candles.length; index += 1) {
    const candle = candles[index];
    for (let step = 0; step < 3; step += 1) {
      trades.push({
        id: id++,
        timestamp: candle.openTime + step * 60_000,
        price: candle.close,
        quantity: candle.volume / 3,
        isBuyerMaker: step === 1,
      });
    }
  }
  return trades.filter((trade) => trade.timestamp <= now);
}

function impactContext(candles, now = BASE + (COUNT + 1) * INTERVAL) {
  return { ...pairContext(candles, {}), trades: tradesFor(candles, now) };
}

test('Square-root impact sizing is bounded, deterministic and falls with participation', async () => {
  const { engine, batch } = await modules();
  const candles = candlesFromReturns(noise(51));
  const now = BASE + (COUNT + 1) * INTERVAL;
  const id = 'square_root_impact_law_sizing';
  const normal = isolatedEvaluate(engine, batch, impactContext(candles, now), id);
  const repeat = isolatedEvaluate(engine, batch, impactContext(candles, now), id);
  const heavy = candles.map((candle, index) => index >= candles.length - 3
    ? { ...candle, volume: candle.volume * 40 }
    : candle);
  const heavyResult = isolatedEvaluate(engine, batch, impactContext(heavy, now), id);
  assert.equal(normal.role, 'SIZING');
  assert.ok(normal.raw !== null && normal.raw > 0 && normal.raw <= 1);
  assert.equal(normal.raw, repeat.raw);
  assert.ok((heavyResult.raw ?? 1) <= (normal.raw ?? 0));
});

test('Square-root impact sizing fails closed without fresh timestamped trades', async () => {
  const { engine, batch } = await modules();
  const candles = candlesFromReturns(noise(51));
  const now = BASE + (COUNT + 1) * INTERVAL;
  const id = 'square_root_impact_law_sizing';
  assert.equal(isolatedEvaluate(engine, batch, pairContext(candles, {}), id)?.raw, null);
  const stale = impactContext(candles, now);
  stale.trades = (stale.trades || []).map((trade) => ({ ...trade, timestamp: trade.timestamp - 100 * INTERVAL }));
  assert.equal(isolatedEvaluate(engine, batch, stale, id)?.raw, null);
  const broken = impactContext(candles, now);
  broken.trades = (broken.trades || []).map((trade, index) => index === 5 ? { ...trade, quantity: 0 } : trade);
  assert.equal(isolatedEvaluate(engine, batch, broken, id)?.raw, null);
});
