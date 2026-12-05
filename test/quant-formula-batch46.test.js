'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch46.ts'),
  ]);
  return { engine, batch };
}

const BASE = 1_700_000_000_000;
const INTERVAL = 300_000;
const COUNT = 180;

function noise(seed) {
  let state = seed >>> 0;
  return Array.from({ length: COUNT }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.003;
  });
}

function makeCandles(returns, scale = 100) {
  let level = Math.log(scale);
  const closes = [scale];
  for (const value of returns) { level += value; closes.push(Math.exp(level)); }
  return closes.map((close, index) => ({
    openTime: BASE + index * INTERVAL,
    open: index ? closes[index - 1] : close,
    high: close * 1.0002, low: close * 0.9998, close, volume: 100,
  }));
}

function fixture() {
  const common = noise(11), idioA = noise(21), idioB = noise(31);
  const a = common.map((v, i) => v + idioA[i] * 0.15);
  const b = common.map((v, i) => v * 0.8 + idioB[i] * 0.2);
  const c = common.map((v, i) => v * 1.1 + idioA[i] * 0.1);
  return { a: makeCandles(a, 100), b: makeCandles(b, 50), c: makeCandles(c, 250) };
}

function context(data, now = BASE + (COUNT + 1) * INTERVAL) {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', candles: data.a,
    benchmarkCandles: data.b, peerCandles: { ETHUSDT: data.b, SOLUSDT: data.c },
    ticker: null, orderBook: null, now, config: { benchmarkSymbol: 'ETHUSDT' },
  };
}

test('Batch46 registers Johansen basket sizing as a distinct SIZING formula', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH46_FORMULA_IDS], ['johansen_basket_weights_sizing']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch46Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIZING');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 193);
  assert.equal(new Set(ids).size, 193);
  assert.ok(ids.includes('johansen_basket_weights_sizing'));
});

test('Johansen VECM vector is deterministic, bounded, and L1 normalized', async () => {
  const { batch } = await modules();
  const data = fixture();
  const weights = batch.estimateJohansenBasketWeights(context(data));
  const again = batch.estimateJohansenBasketWeights(context(data));
  assert.ok(weights && weights.length === 3);
  assert.ok(weights.every((value) => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.ok(Math.abs(weights.reduce((sum, value) => sum + value, 0) - 1) < 1e-8);
  assert.deepEqual(weights, again);
});

test('Johansen vector is invariant to independent positive price scales', async () => {
  const { batch } = await modules();
  const data = fixture();
  const first = batch.estimateJohansenBasketWeights(context(data));
  const scaled = {
    a: data.a.map((c) => ({ ...c, close: c.close * 7, open: c.open * 7, high: c.high * 7, low: c.low * 7 })),
    b: data.b.map((c) => ({ ...c, close: c.close * 0.2, open: c.open * 0.2, high: c.high * 0.2, low: c.low * 0.2 })),
    c: data.c.map((c) => ({ ...c, close: c.close * 3, open: c.open * 3, high: c.high * 3, low: c.low * 3 })),
  };
  const second = batch.estimateJohansenBasketWeights(context(scaled));
  assert.ok(first && second);
  first.forEach((value, index) => assert.ok(Math.abs(value - second[index]) < 1e-7));
});

test('Johansen basket rejects insufficient, misaligned, singular, and future inputs', async () => {
  const { batch } = await modules();
  const data = fixture();
  assert.equal(batch.estimateJohansenBasketWeights(context({
    a: data.a.slice(0, 80), b: data.b.slice(0, 80), c: data.c.slice(0, 80),
  })), null);
  const shifted = data.c.map((c, i) => ({ ...c, openTime: c.openTime + (i === 20 ? INTERVAL : 0) }));
  assert.equal(batch.estimateJohansenBasketWeights(context({ ...data, c: shifted })), null);
  assert.equal(batch.estimateJohansenBasketWeights(context({ a: data.a, b: data.b, c: data.a })), null, 'duplicate asset path must make the return covariance singular');
  assert.equal(batch.estimateJohansenBasketWeights(context(data, BASE + (COUNT - 1) * INTERVAL)), null);
});

test('Johansen sizing evaluator never enters directional alpha', async () => {
  const { engine, batch } = await modules();
  const data = fixture();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch46Formulas(isolated);
  const snapshot = isolated.evaluateAll(context(data));
  assert.equal(snapshot.formulas[0].role, 'SIZING');
  assert.equal(snapshot.formulas[0].raw, snapshot.sizingScore);
  assert.equal(snapshot.compositeAlphaScore, 0);
  assert.equal(snapshot.direction, 'NEUTRAL');
});
