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
const COUNT_DTW = 249;

function noiseDtw(seed, count = COUNT_DTW) {
  let state = seed >>> 0;
  return Array.from({ length: count }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.0015;
  });
}

function candlesFromReturnsDtw(returns, basePrice = 100) {
  const closes = [basePrice];
  for (const value of returns) closes.push(closes[closes.length - 1] * Math.exp(value));
  return closes.map((close, index) => ({
    openTime: BASE + index * INTERVAL,
    open: index === 0 ? close : closes[index - 1],
    high: close * 1.0001,
    low: close * 0.9999,
    close,
    volume: 1,
  }));
}

function inputDtw(target, peer, now = BASE + (COUNT_DTW + 1) * INTERVAL) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles: target,
    benchmarkCandles: [],
    ticker: null,
    orderBook: null,
    peerCandles: peer ? { ETHUSDT: peer } : {},
    now,
  };
}

function evaluateDtw(engineModule, batchModule, context) {
  const isolated = new engineModule.QuantFormulaEngine({}, false);
  batchModule.registerBatch46DtwFormula(isolated);
  return isolated.evaluateAll(context).formulas[0];
}

test('Batch46 registers DTW as a distinct bounded SIGNAL formula', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH46_FORMULA_IDS], ['dynamic_time_warping_pair_signal','johansen_basket_weights_sizing']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch46DtwFormula(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIGNAL');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 194);
  assert.equal(new Set(ids).size, 194);
  assert.ok(ids.includes('dynamic_time_warping_pair_signal'));
});

test('DTW pair signal fades recent target outperformance and supports the reverse direction', async () => {
  const { engine, batch } = await modules();
  const peerReturns = noiseDtw(23);
  const highReturns = peerReturns.map((value, index) => value + (index >= 229 ? 0.002 : 0));
  const lowReturns = peerReturns.map((value, index) => value + (index >= 229 ? -0.002 : 0));
  const high = evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(highReturns), candlesFromReturnsDtw(peerReturns)));
  const low = evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(lowReturns), candlesFromReturnsDtw(peerReturns)));
  assert.ok(high.raw !== null && high.raw < -0.1 && high.raw >= -1);
  assert.ok(low.raw !== null && low.raw > 0.1 && low.raw <= 1);
  assert.ok(Number.isFinite(high.normalized) && Math.abs(high.normalized) <= 1);
  assert.ok(Number.isFinite(low.normalized) && Math.abs(low.normalized) <= 1);
});

test('DTW signal is deterministic and invariant to absolute price scale', async () => {
  const { engine, batch } = await modules();
  const peerReturns = noiseDtw(23);
  const targetReturns = peerReturns.map((value, index) => value + (index >= 229 ? 0.002 : 0));
  const first = evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(targetReturns), candlesFromReturnsDtw(peerReturns, 100)));
  const scaled = evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(targetReturns, 10_000), candlesFromReturnsDtw(peerReturns, 50_000)));
  const repeat = evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(targetReturns), candlesFromReturnsDtw(peerReturns)));
  assert.equal(first.raw, repeat.raw);
  assert.ok(first.raw !== null && Math.abs(first.raw - scaled.raw) < 1e-10);
});

test('DTW fails closed for short, flat, absent, misaligned, duplicate, future and irregular pair data', async () => {
  const { engine, batch } = await modules();
  const peerReturns = noiseDtw(23);
  const target = candlesFromReturnsDtw(peerReturns.map((value, index) => value + (index >= 229 ? 0.002 : 0)));
  const peer = candlesFromReturnsDtw(peerReturns);
  const shortResult = evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(noiseDtw(23, 60)), candlesFromReturnsDtw(noiseDtw(93, 60))));
  assert.equal(shortResult?.raw, null);
  assert.equal(evaluateDtw(engine, batch, inputDtw(candlesFromReturnsDtw(Array(COUNT_DTW).fill(0)), peer))?.raw, null);
  assert.equal(evaluateDtw(engine, batch, inputDtw(target, null))?.raw, null);
  assert.equal(evaluateDtw(engine, batch, inputDtw(target, peer.map((candle) => ({ ...candle, openTime: candle.openTime + 1 }))))?.raw, null);
  const duplicate = peer.slice();
  duplicate[10] = { ...duplicate[10], openTime: duplicate[9].openTime };
  assert.equal(evaluateDtw(engine, batch, inputDtw(target, duplicate))?.raw, null);
  assert.equal(evaluateDtw(engine, batch, inputDtw(target, peer, BASE + (COUNT_DTW - 1) * INTERVAL))?.raw, null);
  assert.equal(evaluateDtw(engine, batch, inputDtw(target, peer.filter((_, index) => index !== 80)))?.raw, null);
  assert.ok(evaluateDtw(engine, batch, inputDtw(target, peer, BASE + COUNT_DTW * INTERVAL))?.raw !== null, 'open final candle is excluded while closed pair history remains usable');
});

const COUNT_JOH = 180;

function noiseJoh(seed) {
  let state = seed >>> 0;
  return Array.from({ length: COUNT_JOH }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.003;
  });
}

function makeCandlesJoh(returns, scale = 100) {
  let level = Math.log(scale);
  const closes = [scale];
  for (const value of returns) { level += value; closes.push(Math.exp(level)); }
  return closes.map((close, index) => ({
    openTime: BASE + index * INTERVAL,
    open: index ? closes[index - 1] : close,
    high: close * 1.0002, low: close * 0.9998, close, volume: 100,
  }));
}

function fixtureJoh() {
  const common = noiseJoh(11), idioA = noiseJoh(21), idioB = noiseJoh(31);
  const a = common.map((v, i) => v + idioA[i] * 0.15);
  const b = common.map((v, i) => v * 0.8 + idioB[i] * 0.2);
  const c = common.map((v, i) => v * 1.1 + idioA[i] * 0.1);
  return { a: makeCandlesJoh(a, 100), b: makeCandlesJoh(b, 50), c: makeCandlesJoh(c, 250) };
}

function contextJoh(data, now = BASE + (COUNT_JOH + 1) * INTERVAL) {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', candles: data.a,
    benchmarkCandles: data.b, peerCandles: { ETHUSDT: data.b, SOLUSDT: data.c },
    ticker: null, orderBook: null, now, config: { benchmarkSymbol: 'ETHUSDT' },
  };
}

test('Batch46 registers Johansen basket sizing as a distinct SIZING formula', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH46_FORMULA_IDS], ['dynamic_time_warping_pair_signal','johansen_basket_weights_sizing']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch46JohansenFormula(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIZING');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 194);
  assert.equal(new Set(ids).size, 194);
  assert.ok(ids.includes('johansen_basket_weights_sizing'));
});

test('Johansen VECM vector is deterministic, bounded, and L1 normalized', async () => {
  const { batch } = await modules();
  const data = fixtureJoh();
  const weights = batch.estimateJohansenBasketWeights(contextJoh(data));
  const again = batch.estimateJohansenBasketWeights(contextJoh(data));
  assert.ok(weights && weights.length === 3);
  assert.ok(weights.every((value) => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.ok(Math.abs(weights.reduce((sum, value) => sum + value, 0) - 1) < 1e-8);
  assert.deepEqual(weights, again);
});

test('Johansen vector is invariant to independent positive price scales', async () => {
  const { batch } = await modules();
  const data = fixtureJoh();
  const first = batch.estimateJohansenBasketWeights(contextJoh(data));
  const scaled = {
    a: data.a.map((c) => ({ ...c, close: c.close * 7, open: c.open * 7, high: c.high * 7, low: c.low * 7 })),
    b: data.b.map((c) => ({ ...c, close: c.close * 0.2, open: c.open * 0.2, high: c.high * 0.2, low: c.low * 0.2 })),
    c: data.c.map((c) => ({ ...c, close: c.close * 3, open: c.open * 3, high: c.high * 3, low: c.low * 3 })),
  };
  const second = batch.estimateJohansenBasketWeights(contextJoh(scaled));
  assert.ok(first && second);
  first.forEach((value, index) => assert.ok(Math.abs(value - second[index]) < 1e-7));
});

test('Johansen basket rejects insufficient, misaligned, singular, and future inputs', async () => {
  const { batch } = await modules();
  const data = fixtureJoh();
  assert.equal(batch.estimateJohansenBasketWeights(contextJoh({
    a: data.a.slice(0, 80), b: data.b.slice(0, 80), c: data.c.slice(0, 80),
  })), null);
  const shifted = data.c.map((c, i) => ({ ...c, openTime: c.openTime + (i === 20 ? INTERVAL : 0) }));
  assert.equal(batch.estimateJohansenBasketWeights(contextJoh({ ...data, c: shifted })), null);
  assert.equal(batch.estimateJohansenBasketWeights(contextJoh({ a: data.a, b: data.b, c: data.a })), null, 'duplicate asset path must make the return covariance singular');
  assert.equal(batch.estimateJohansenBasketWeights(contextJoh(data, BASE + (COUNT_JOH - 1) * INTERVAL)), null);
});

test('Johansen sizing evaluator never enters directional alpha', async () => {
  const { engine, batch } = await modules();
  const data = fixtureJoh();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch46JohansenFormula(isolated);
  const snapshot = isolated.evaluateAll(contextJoh(data));
  assert.equal(snapshot.formulas[0].role, 'SIZING');
  assert.equal(snapshot.formulas[0].raw, snapshot.sizingScore);
  assert.equal(snapshot.compositeAlphaScore, 0);
  assert.equal(snapshot.direction, 'NEUTRAL');
});
