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
const COUNT = 249;

function noise(seed, count = COUNT) {
  let state = seed >>> 0;
  return Array.from({ length: count }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.0015;
  });
}

function candlesFromReturns(returns, basePrice = 100) {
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

function input(target, peer, now = BASE + (COUNT + 1) * INTERVAL) {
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

function evaluate(engineModule, batchModule, context) {
  const isolated = new engineModule.QuantFormulaEngine({}, false);
  batchModule.registerBatch46Formulas(isolated);
  return isolated.evaluateAll(context).formulas[0];
}

test('Batch46 registers DTW as a distinct bounded SIGNAL formula', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH46_FORMULA_IDS], ['dynamic_time_warping_pair_signal']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch46Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIGNAL');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 193);
  assert.equal(new Set(ids).size, 193);
  assert.ok(ids.includes('dynamic_time_warping_pair_signal'));
});

test('DTW pair signal fades recent target outperformance and supports the reverse direction', async () => {
  const { engine, batch } = await modules();
  const peerReturns = noise(23);
  const highReturns = peerReturns.map((value, index) => value + (index >= 229 ? 0.002 : 0));
  const lowReturns = peerReturns.map((value, index) => value + (index >= 229 ? -0.002 : 0));
  const high = evaluate(engine, batch, input(candlesFromReturns(highReturns), candlesFromReturns(peerReturns)));
  const low = evaluate(engine, batch, input(candlesFromReturns(lowReturns), candlesFromReturns(peerReturns)));
  assert.ok(high.raw !== null && high.raw < -0.1 && high.raw >= -1);
  assert.ok(low.raw !== null && low.raw > 0.1 && low.raw <= 1);
  assert.ok(Number.isFinite(high.normalized) && Math.abs(high.normalized) <= 1);
  assert.ok(Number.isFinite(low.normalized) && Math.abs(low.normalized) <= 1);
});

test('DTW signal is deterministic and invariant to absolute price scale', async () => {
  const { engine, batch } = await modules();
  const peerReturns = noise(23);
  const targetReturns = peerReturns.map((value, index) => value + (index >= 229 ? 0.002 : 0));
  const first = evaluate(engine, batch, input(candlesFromReturns(targetReturns), candlesFromReturns(peerReturns, 100)));
  const scaled = evaluate(engine, batch, input(candlesFromReturns(targetReturns, 10_000), candlesFromReturns(peerReturns, 50_000)));
  const repeat = evaluate(engine, batch, input(candlesFromReturns(targetReturns), candlesFromReturns(peerReturns)));
  assert.equal(first.raw, repeat.raw);
  assert.ok(first.raw !== null && Math.abs(first.raw - scaled.raw) < 1e-10);
});

test('DTW fails closed for short, flat, absent, misaligned, duplicate, future and irregular pair data', async () => {
  const { engine, batch } = await modules();
  const peerReturns = noise(23);
  const target = candlesFromReturns(peerReturns.map((value, index) => value + (index >= 229 ? 0.002 : 0)));
  const peer = candlesFromReturns(peerReturns);
  const shortResult = evaluate(engine, batch, input(candlesFromReturns(noise(23, 60)), candlesFromReturns(noise(93, 60))));
  assert.equal(shortResult?.raw, null);
  assert.equal(evaluate(engine, batch, input(candlesFromReturns(Array(COUNT).fill(0)), peer))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, null))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, peer.map((candle) => ({ ...candle, openTime: candle.openTime + 1 }))))?.raw, null);
  const duplicate = peer.slice();
  duplicate[10] = { ...duplicate[10], openTime: duplicate[9].openTime };
  assert.equal(evaluate(engine, batch, input(target, duplicate))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, peer, BASE + (COUNT - 1) * INTERVAL))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, peer.filter((_, index) => index !== 80)))?.raw, null);
  assert.ok(evaluate(engine, batch, input(target, peer, BASE + COUNT * INTERVAL))?.raw !== null, 'open final candle is excluded while closed pair history remains usable');
});
