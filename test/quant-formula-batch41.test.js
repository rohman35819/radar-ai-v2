'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch41.ts'),
  ]);
  return { engine, batch };
}

function returnsWithDrift(drift, count = 250) {
  return Array.from({ length: count }, (_, index) =>
    drift + 0.001 * (Math.sin(index * 1.7) * 0.8 + Math.cos(index * 0.37) * 0.6));
}

function candlesFromReturns(returns, base = 1_700_000_000_000) {
  const candles = [{ openTime: base, open: 100, high: 100, low: 100, close: 100, volume: 1 }];
  let logPrice = Math.log(100);
  for (let index = 0; index < returns.length; index += 1) {
    const value = returns[index];
    if (value === undefined) throw new Error('missing synthetic return');
    logPrice += value;
    const close = Math.exp(logPrice);
    const previous = candles[candles.length - 1].close;
    candles.push({
      openTime: base + (index + 1) * 300_000,
      open: previous,
      high: Math.max(previous, close),
      low: Math.min(previous, close),
      close,
      volume: 1,
    });
  }
  return candles;
}

function input(candles, now) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles,
    benchmarkCandles: [],
    ticker: null,
    orderBook: null,
    peerCandles: {},
    now,
  };
}

function seededUniform(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
    value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
    return ((value ^ (value >>> 16)) >>> 0) / 4_294_967_296;
  };
}

function sampleVariance(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
}

test('Batch 41 registers Sobol QMC as a distinct 24-dimensional RISK_FILTER', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH41_FORMULA_IDS], ['sobol_qmc_expected_drawdown_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch41Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('sobol_qmc_expected_drawdown_risk_filter'));
  assert.equal(ids.length, 188);
  assert.equal(new Set(ids).size, 188);
});

test('Joe-Kuo Sobol prefix matches the published 2D reference points', async () => {
  const { batch } = await loadModules();
  const sample = batch.createSobolSampler(2, 0);
  const expected = [
    [0, 0],
    [0.5, 0.5],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.375, 0.375],
    [0.875, 0.875],
    [0.625, 0.125],
    [0.125, 0.625],
  ];
  for (let index = 0; index < expected.length; index += 1) {
    const point = sample(index);
    assert.deepEqual(point.map((value) => Math.floor(value * 4_294_967_296)), expected[index].map((value) => value * 4_294_967_296));
  }
});

test('24D Sobol projections remain stratified after deterministic digital shifts', async () => {
  const { batch } = await loadModules();
  for (const seed of [0, 7, 12345]) {
    const sample = batch.createSobolSampler(24, seed);
    const counts = Array.from({ length: 24 }, () => new Array(256).fill(0));
    for (let index = 0; index < 256; index += 1) {
      const point = sample(index);
      for (let dimension = 0; dimension < 24; dimension += 1) {
        const value = point[dimension];
        assert.ok(value > 0 && value < 1);
        counts[dimension][Math.floor(value * 256)] += 1;
      }
    }
    for (const dimension of counts) assert.ok(dimension.every((count) => count === 1));
  }
});

test('randomized Sobol QMC reduces replicate variance on a smooth 24D integral vs pseudo-random MC', async () => {
  const { batch } = await loadModules();
  const qmcMeans = [];
  const mcMeans = [];
  const paths = 1024;
  for (let replicate = 1; replicate <= 12; replicate += 1) {
    const sobol = batch.createSobolSampler(24, replicate * 7919);
    let qmcSum = 0;
    for (let index = 0; index < paths; index += 1) {
      const point = sobol(index);
      qmcSum += Math.exp(point.reduce((sum, value) => sum + value, 0) / 24);
    }
    qmcMeans.push(qmcSum / paths);

    const random = seededUniform(replicate * 104729);
    let mcSum = 0;
    for (let index = 0; index < paths; index += 1) {
      let mean = 0;
      for (let dimension = 0; dimension < 24; dimension += 1) mean += random();
      mcSum += Math.exp(mean / 24);
    }
    mcMeans.push(mcSum / paths);
  }
  const qmcReplicates = qmcMeans;
  const mcReplicates = mcMeans;
  assert.ok(sampleVariance(qmcReplicates) < sampleVariance(mcReplicates) * 0.1,
    'randomized Sobol should materially reduce replicate variance for this smooth test integral');
});

test('Sobol estimator is deterministic, bounded and uses 2,048 points in 24 dimensions', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({ seed: 12345 }, false);
  batch.registerBatch41Formulas(isolated);
  const base = 1_700_000_000_000;
  const now = base + 250 * 300_000;
  const candles = candlesFromReturns(returnsWithDrift(0.0001), base);
  const context = input(candles, now);
  const estimate = batch.estimateSobolDrawdown({
    ...context,
    config: { ...engine.DEFAULT_ENGINE_CONFIG, seed: 12345 },
    features: {},
    advanced: {},
  });
  assert.ok(estimate);
  assert.equal(estimate.sampleCount, 2048);
  assert.equal(estimate.dimensionCount, 24);
  assert.ok(estimate.expectedDrawdown > 0);
  assert.ok(estimate.score >= 0 && estimate.score <= 1);
  const first = isolated.evaluateAll(context).formulas.find((item) => item.id === 'sobol_qmc_expected_drawdown_risk_filter');
  const second = isolated.evaluateAll(context).formulas.find((item) => item.id === 'sobol_qmc_expected_drawdown_risk_filter');
  assert.ok(first);
  assert.equal(first.raw, second.raw);
  assert.equal(first.raw, estimate.score);
});

test('Sobol inverse normal maps central and tail probabilities accurately', async () => {
  const { batch } = await loadModules();
  assert.equal(batch.inverseNormalCdf(0.5), 0);
  assert.ok(Math.abs(batch.inverseNormalCdf(0.975) - 1.959963986120195) < 1e-8);
  assert.ok(Math.abs(batch.inverseNormalCdf(0.025) + 1.959963986120195) < 1e-8);
  assert.equal(batch.inverseNormalCdf(0), null);
  assert.equal(batch.inverseNormalCdf(1), null);
});

test('Sobol estimator fails closed for short, flat, irregular, future and malformed candles', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({ seed: 12345 }, false);
  batch.registerBatch41Formulas(isolated);
  const base = 1_700_000_000_000;
  const valid = candlesFromReturns(returnsWithDrift(0.0001), base);
  const now = base + 250 * 300_000;
  const short = candlesFromReturns(new Array(119).fill(0.0001), base);
  const flat = candlesFromReturns(new Array(250).fill(0), base);
  const irregular = valid.map((candle, index) =>
    index === 80 ? { ...candle, openTime: candle.openTime + 1 } : candle);
  const future = valid.map((candle, index) =>
    index === valid.length - 1 ? { ...candle, openTime: now + 1 } : candle);
  const malformed = valid.map((candle, index) =>
    index === 80 ? { ...candle, close: Number.NaN } : candle);
  for (const candles of [short, flat, irregular, future, malformed]) {
    assert.equal(isolated.evaluateAll(input(candles, now)).formulas[0].raw, null);
  }
});
