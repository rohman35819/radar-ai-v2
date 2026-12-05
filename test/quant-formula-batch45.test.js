'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch45.ts'),
  ]);
  return { engine, batch };
}

const BASE = 1_700_000_000_000;
const INTERVAL = 300_000;
const COUNT = 256;

function noise(seed, count = COUNT) {
  let state = seed >>> 0;
  return Array.from({ length: count }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.002;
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
  batchModule.registerBatch45Formulas(isolated);
  return isolated.evaluateAll(context).formulas[0];
}

test('Batch45 registers DCC-GARCH as a distinct bounded RISK_FILTER', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH45_FORMULA_IDS], ['dcc_garch_correlation_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch45Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 192);
  assert.equal(new Set(ids).size, 192);
  assert.ok(ids.includes('dcc_garch_correlation_risk_filter'));
});

test('DCC-GARCH detects high conditional dependence and separates an independent pair', async () => {
  const { engine, batch } = await modules();
  const left = noise(13);
  const independentNoise = noise(93);
  const correlated = left.map((value, index) => 0.85 * value + 0.25 * independentNoise[index]);
  const independent = noise(551);
  const high = evaluate(engine, batch, input(candlesFromReturns(left), candlesFromReturns(correlated)));
  const low = evaluate(engine, batch, input(candlesFromReturns(left), candlesFromReturns(independent)));
  assert.ok(high.raw !== null && high.raw >= 0 && high.raw < 0.25, 'high conditional correlation must reduce the risk-approval score');
  assert.ok(low.raw !== null && low.raw > 0.5 && low.raw <= 1, 'low conditional correlation must preserve risk-approval strength');
  assert.equal(high.normalized, high.raw);
  assert.equal(low.normalized, low.raw);
});

test('DCC-GARCH is deterministic and invariant to absolute asset price scale', async () => {
  const { engine, batch } = await modules();
  const left = noise(13);
  const independentNoise = noise(93);
  const right = left.map((value, index) => 0.8 * value + 0.2 * independentNoise[index]);
  const first = evaluate(engine, batch, input(candlesFromReturns(left), candlesFromReturns(right, 100)));
  const scaled = evaluate(engine, batch, input(candlesFromReturns(left, 10_000), candlesFromReturns(right, 50_000)));
  const repeat = evaluate(engine, batch, input(candlesFromReturns(left), candlesFromReturns(right)));
  assert.equal(first.raw, repeat.raw);
  assert.ok(first.raw !== null && Math.abs(first.raw - scaled.raw) < 1e-10);
});

test('DCC-GARCH fails closed for short, flat, absent, misaligned, duplicate and future pair data', async () => {
  const { engine, batch } = await modules();
  const left = noise(13);
  const right = noise(93);
  const target = candlesFromReturns(left);
  const peer = candlesFromReturns(right);
  assert.equal(evaluate(engine, batch, input(candlesFromReturns(noise(13, 80)), candlesFromReturns(noise(93, 80))))?.raw, null);
  assert.equal(evaluate(engine, batch, input(candlesFromReturns(Array(COUNT).fill(0)), peer))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, null))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, peer.map((candle) => ({ ...candle, openTime: candle.openTime + 1 }))))?.raw, null);
  const duplicate = peer.slice();
  duplicate[10] = { ...duplicate[10], openTime: duplicate[9].openTime };
  assert.equal(evaluate(engine, batch, input(target, duplicate))?.raw, null);
  assert.ok(evaluate(engine, batch, input(target, peer, BASE + COUNT * INTERVAL))?.raw !== null, 'in-progress final candle is excluded while closed history remains usable');
  assert.equal(evaluate(engine, batch, input(target, peer, BASE + (COUNT - 1) * INTERVAL))?.raw, null);
  assert.equal(evaluate(engine, batch, input(target, peer.filter((_, index) => index !== 80)))?.raw, null);
});
