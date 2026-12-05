'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch38.ts'),
  ]);
  return { engine, batch };
}

function cirReturns({ drift = 0.0002, blocks = 80 } = {}) {
  const returns = [];
  const kappa = 0.08;
  const theta = 0.00012;
  const sigma = 0.0003;
  const dt = 5;
  const decay = Math.exp(-kappa * dt);
  const shocks = [0.2, -0.8, 0.6, -1.1, 0.4, 1.0, -0.5, 0.9];
  const blockPattern = [1, -1, 0.5, -0.5, 0];
  let state = 0.0003;

  for (let block = 0; block < blocks; block += 1) {
    if (block > 0) {
      const conditionalVarianceScale =
        (state * decay * (1 - decay) / kappa) +
        (theta * (1 - decay) ** 2 / (2 * kappa));
      const conditionalVariance = sigma ** 2 * conditionalVarianceScale;
      state = theta + (state - theta) * decay +
        Math.sqrt(conditionalVariance) * shocks[block % shocks.length];
      state = Math.max(1e-7, state);
    }
    for (const shock of blockPattern) returns.push(drift + Math.sqrt(state) * shock);
  }
  return returns;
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

test('Batch 38 registers CIR variance-state as a distinct SIGNAL evaluator', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH38_FORMULA_IDS], ['cir_variance_state_signal']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch38Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIGNAL');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('cir_variance_state_signal'));
  assert.equal(ids.length, 188);
  assert.equal(new Set(ids).size, 188);
});

test('CIR conditional-moment fit scales positive and negative recent drift by forecast variance', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch38Formulas(isolated);
  const base = 1_700_000_000_000;
  const positive = candlesFromReturns(cirReturns({ drift: 0.0002 }), base);
  const negative = candlesFromReturns(cirReturns({ drift: -0.0002 }), base);
  const now = base + 400 * 300_000;
  const score = (candles) => isolated.evaluateAll(input(candles, now)).formulas[0].raw;
  const positiveScore = score(positive);
  const negativeScore = score(negative);
  assert.ok(Number.isFinite(positiveScore), `positive CIR signal unavailable: ${positiveScore}`);
  assert.ok(Number.isFinite(negativeScore), `negative CIR signal unavailable: ${negativeScore}`);
  assert.ok(positiveScore > 0, `expected positive drift signal, received ${positiveScore}`);
  assert.ok(negativeScore < 0, `expected negative drift signal, received ${negativeScore}`);
  assert.ok(positiveScore <= 1 && positiveScore >= -1);
  assert.ok(negativeScore <= 1 && negativeScore >= -1);
});

test('CIR model fails closed for insufficient, flat, irregular, future and malformed candle data', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch38Formulas(isolated);
  const base = 1_700_000_000_000;
  const valid = candlesFromReturns(cirReturns(), base);
  const now = base + 400 * 300_000;
  const short = candlesFromReturns(new Array(299).fill(0.0001), base);
  const flat = candlesFromReturns(new Array(400).fill(0), base);
  const irregular = valid.map((candle, index) =>
    index === 100 ? { ...candle, openTime: candle.openTime + 1 } : candle);
  const future = valid.map((candle, index) =>
    index === valid.length - 1 ? { ...candle, openTime: now + 1 } : candle);
  const malformed = valid.map((candle, index) =>
    index === 100 ? { ...candle, close: Number.NaN } : candle);
  for (const candles of [short, flat, irregular, future, malformed]) {
    assert.equal(isolated.evaluateAll(input(candles, now)).formulas[0].raw, null);
  }
});
