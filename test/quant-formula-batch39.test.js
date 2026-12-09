'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch39.ts'),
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

test('Batch 39 registers a distinct path-dependent Monte Carlo RISK_FILTER', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH39_FORMULA_IDS], ['monte_carlo_path_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch39Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('monte_carlo_path_risk_filter'));
  assert.equal(ids.length, 197);
  assert.equal(new Set(ids).size, 197);
});

test('Monte Carlo path risk is deterministic and responds to adverse versus favorable drift', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch39Formulas(isolated);
  const base = 1_700_000_000_000;
  const now = base + 250 * 300_000;
  const positive = candlesFromReturns(returnsWithDrift(0.0004), base);
  const negative = candlesFromReturns(returnsWithDrift(-0.0004), base);
  const score = (candles) => isolated.evaluateAll(input(candles, now)).formulas[0].raw;
  const positiveScore = score(positive);
  const negativeScore = score(negative);
  assert.equal(score(positive), positiveScore);
  assert.ok(Number.isFinite(positiveScore));
  assert.ok(Number.isFinite(negativeScore));
  assert.ok(positiveScore > negativeScore, `favorable drift should reduce path drawdown risk: ${positiveScore} <= ${negativeScore}`);
  assert.ok(positiveScore >= 0 && positiveScore <= 1);
  assert.ok(negativeScore >= 0 && negativeScore <= 1);
});

test('Monte Carlo path risk fails closed for short, flat, irregular, future and malformed candles', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch39Formulas(isolated);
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
