'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch36.ts'),
  ]);
  return { engine, batch };
}

function candlesFromReturns(returns, base = 1_700_000_000_000) {
  const candles = [{ openTime: base, open: 100, high: 100, low: 100, close: 100, volume: 1 }];
  let logPrice = Math.log(100);
  for (let i = 0; i < returns.length; i += 1) {
    logPrice += returns[i];
    const close = Math.exp(logPrice);
    const previous = candles[candles.length - 1].close;
    candles.push({
      openTime: base + (i + 1) * 300_000,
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

function lowVolatility(count) {
  return Array.from({ length: count }, (_, index) => [0.0008, -0.0007, 0.0005, -0.0006][index % 4]);
}

function highVolatility(count) {
  return Array.from({ length: count }, (_, index) => [0.025, -0.021, 0.018, -0.023][index % 4]);
}

test('Batch 36 registers the observed two-state Markov regime as a RISK_FILTER', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH36_FORMULA_IDS], ['markov_regime_switching_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch36Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('markov_regime_switching_risk_filter'));
  assert.equal(ids.length, 189);
  assert.equal(new Set(ids).size, 189);
});

test('Markov regime filter assigns greater next-period risk after a high-volatility terminal regime', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch36Formulas(isolated);
  const base = 1_700_000_000_000;
  const lowThenHigh = candlesFromReturns([...lowVolatility(120), ...highVolatility(120)], base);
  const highThenLow = candlesFromReturns([...highVolatility(120), ...lowVolatility(120)], base);
  const now = base + 241 * 300_000;
  const score = (candles) => isolated.evaluateAll(input(candles, now)).formulas[0].raw;
  const highRisk = score(lowThenHigh);
  const lowRisk = score(highThenLow);
  assert.ok(Number.isFinite(highRisk));
  assert.ok(Number.isFinite(lowRisk));
  assert.ok(highRisk < lowRisk, `expected higher risk after high-vol regime: ${highRisk} vs ${lowRisk}`);
  assert.ok(highRisk >= 0 && highRisk <= 1);
  assert.ok(lowRisk >= 0 && lowRisk <= 1);
});

test('Markov regime filter fails closed for short, flat, irregular, future and malformed candle history', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch36Formulas(isolated);
  const base = 1_700_000_000_000;
  const now = base + 241 * 300_000;
  const valid = candlesFromReturns([...lowVolatility(120), ...highVolatility(120)], base);
  const short = candlesFromReturns(lowVolatility(30), base);
  const flat = candlesFromReturns(new Array(120).fill(0), base);
  const irregular = valid.map((candle, index) => index === 100 ? { ...candle, openTime: candle.openTime + 1 } : candle);
  const future = valid.map((candle, index) => index === valid.length - 1 ? { ...candle, openTime: now + 1 } : candle);
  const malformed = valid.map((candle, index) => index === 100 ? { ...candle, close: Number.NaN } : candle);
  for (const candles of [short, flat, irregular, future, malformed]) {
    assert.equal(isolated.evaluateAll(input(candles, now)).formulas[0].raw, null);
  }
});
