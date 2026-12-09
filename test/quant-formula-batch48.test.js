'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch48.ts'),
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

function context(candles, peers = {}, extra = {}) {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', candles,
    benchmarkCandles: peers.ETHUSDT || [],
    peerCandles: peers, ticker: null, orderBook: null,
    now: BASE + (COUNT + 1) * INTERVAL, ...extra,
  };
}

function isolatedEvaluate(engine, batch, input, id) {
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch48Formulas(isolated);
  return isolated.evaluateAll(input).formulas.find((item) => item.id === id);
}

test('Batch48 registers three distinct catalogue formulas', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH48_FORMULA_IDS], [
    'vwap_signal',
    'johansen_trace_test_risk_filter',
    'almgren_chriss_market_impact_sizing',
  ]);
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 200);
  assert.equal(new Set(ids).size, 200);
  for (const id of batch.BATCH48_FORMULA_IDS) assert.ok(ids.includes(id));
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch48Formulas(isolated);
  assert.deepEqual(isolated.listFormulas().map((item) => item.role), ['SIGNAL', 'RISK_FILTER', 'SIZING']);
});

test('VWAP deviation is bounded, deterministic and responds to the closed-bar direction', async () => {
  const { engine, batch } = await modules();
  const id = 'vwap_signal';
  const candles = candlesFromReturns(noise(11));
  const normal = isolatedEvaluate(engine, batch, context(candles), id);
  const repeat = isolatedEvaluate(engine, batch, context(candles), id);
  const pumped = candles.map((candle, index) => index === candles.length - 1
    ? { ...candle, close: candle.close * 1.2, high: candle.close * 1.21 }
    : candle);
  const stressed = isolatedEvaluate(engine, batch, context(pumped), id);
  assert.equal(normal.role, 'SIGNAL');
  assert.ok(normal.raw !== null && normal.raw >= -1 && normal.raw <= 1);
  assert.equal(normal.raw, repeat.raw);
  assert.ok((stressed.raw ?? 0) > (normal.raw ?? 0));
});

test('VWAP fails closed on short, flat-volume, duplicate, future and unclosed data', async () => {
  const { engine, batch } = await modules();
  const id = 'vwap_signal';
  const candles = candlesFromReturns(noise(11));
  assert.equal(isolatedEvaluate(engine, batch, context(candles.slice(0, 60)), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, context(candles.map((candle) => ({ ...candle, volume: 0 }))), id)?.raw, null);
  const duplicate = candles.slice();
  duplicate[20] = { ...duplicate[20], openTime: duplicate[19].openTime };
  assert.equal(isolatedEvaluate(engine, batch, context(duplicate), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, { ...context(candles), now: BASE + 2 * INTERVAL }, id)?.raw, null);
});

test('Johansen trace is bounded, deterministic and scale invariant with three aligned assets', async () => {
  const { engine, batch } = await modules();
  const id = 'johansen_trace_test_risk_filter';
  const common = noise(21);
  const a = candlesFromReturns(common);
  const b = candlesFromReturns(common.map((value, i) => value + noise(31, COUNT)[i] * 0.05), 50);
  const c = candlesFromReturns(common.map((value, i) => value * 1.1 + noise(41, COUNT)[i] * 0.04), 250);
  const peers = { ETHUSDT: b, SOLUSDT: c };
  const first = isolatedEvaluate(engine, batch, context(a, peers), id);
  const repeat = isolatedEvaluate(engine, batch, context(a, peers), id);
  const scaled = isolatedEvaluate(engine, batch, context(a, {
    ETHUSDT: b.map((candle) => ({ ...candle, close: candle.close * 7, open: candle.open * 7, high: candle.high * 7, low: candle.low * 7 })),
    SOLUSDT: c.map((candle) => ({ ...candle, close: candle.close * 0.3, open: candle.open * 0.3, high: candle.high * 0.3, low: candle.low * 0.3 })),
  }), id);
  assert.equal(first.role, 'RISK_FILTER');
  assert.ok(first.raw !== null && first.raw >= 0 && first.raw <= 1);
  assert.equal(first.raw, repeat.raw);
  assert.ok(Math.abs((first.raw ?? 0) - (scaled.raw ?? 0)) < 1e-8);
});

test('Johansen trace fails closed without three aligned assets or with malformed histories', async () => {
  const { engine, batch } = await modules();
  const id = 'johansen_trace_test_risk_filter';
  const common = noise(21);
  const a = candlesFromReturns(common);
  const b = candlesFromReturns(common, 50);
  const c = candlesFromReturns(common, 250);
  assert.equal(isolatedEvaluate(engine, batch, context(a, { ETHUSDT: b }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, context(a, { ETHUSDT: b, SOLUSDT: c }, { now: BASE + 2 * INTERVAL }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, context(a, { ETHUSDT: b.slice(0, 60), SOLUSDT: c.slice(0, 60) }), id)?.raw, null);
  assert.equal(isolatedEvaluate(engine, batch, context(a, {
    ETHUSDT: b, SOLUSDT: c.map((candle, i) => i === 30 ? { ...candle, openTime: candle.openTime + 1 } : candle),
  }), id)?.raw, null);
});

function tradesFor(candles, now) {
  let id = 1;
  const trades = [];
  for (let index = candles.length - 36; index < candles.length; index += 1) {
    const candle = candles[index];
    for (let step = 0; step < 3; step += 1) {
      trades.push({
        id: id++, timestamp: candle.openTime + step * 60_000,
        price: candle.close, quantity: candle.volume / 3, isBuyerMaker: step === 1,
      });
    }
  }
  return trades.filter((trade) => trade.timestamp <= now);
}

test('Almgren–Chriss sizing is bounded, deterministic and decreases with participation', async () => {
  const { engine, batch } = await modules();
  const id = 'almgren_chriss_market_impact_sizing';
  const candles = candlesFromReturns(noise(51));
  const input = context(candles, {}, { trades: tradesFor(candles, BASE + (COUNT + 1) * INTERVAL) });
  const first = isolatedEvaluate(engine, batch, input, id);
  const repeat = isolatedEvaluate(engine, batch, input, id);
  const heavy = candles.map((candle, index) => index >= candles.length - 3
    ? { ...candle, volume: candle.volume * 40 } : candle);
  const heavyResult = isolatedEvaluate(engine, batch, context(heavy, {}, {
    trades: tradesFor(heavy, BASE + (COUNT + 1) * INTERVAL),
  }), id);
  assert.equal(first.role, 'SIZING');
  assert.ok(first.raw !== null && first.raw > 0 && first.raw <= 1);
  assert.equal(first.raw, repeat.raw);
  assert.ok((heavyResult.raw ?? 1) <= (first.raw ?? 0));
});

test('Almgren–Chriss sizing fails closed without valid fresh trades', async () => {
  const { engine, batch } = await modules();
  const id = 'almgren_chriss_market_impact_sizing';
  const candles = candlesFromReturns(noise(51));
  assert.equal(isolatedEvaluate(engine, batch, context(candles), id)?.raw, null);
  const staleTrades = tradesFor(candles, BASE + (COUNT + 1) * INTERVAL)
    .map((trade) => ({ ...trade, timestamp: trade.timestamp - 100 * INTERVAL }));
  assert.equal(isolatedEvaluate(engine, batch, context(candles, {}, { trades: staleTrades }), id)?.raw, null);
});
