'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch29.ts'),
  ]);
  return { engine, batch };
}

function candlesFromReturns(returns) {
  const rows = [];
  let close = 100;
  const start = 1_700_000_000_000;
  rows.push({ openTime: start, open: close, high: close * 1.001, low: close * 0.999, close, volume: 1000 });
  for (let index = 0; index < returns.length; index += 1) {
    const previous = close;
    close *= Math.exp(returns[index]);
    rows.push({
      openTime: start + (index + 1) * 300_000,
      open: previous,
      high: Math.max(previous, close) * 1.001,
      low: Math.min(previous, close) * 0.999,
      close,
      volume: 1000 + index,
    });
  }
  return rows;
}

function input(candles, now = 1_700_100_000_000) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles,
    benchmarkCandles: candles,
    ticker: null,
    orderBook: null,
    peerCandles: {},
    now,
  };
}

function heavyTailedReturns(count = 240) {
  return Array.from({ length: count }, (_, index) => {
    const base = Math.sin(index * 1.37) * 0.00012;
    if (index % 40 === 0) return base + 0.004;
    if (index % 40 === 20) return base - 0.004;
    return base;
  });
}

test('Batch 29 registers Variance Gamma as a distinct RISK_FILTER', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH29_FORMULA_IDS], ['variance_gamma_process_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch29Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('variance_gamma_process_risk_filter'));
  assert.equal(ids.length, 170);
  assert.equal(new Set(ids).size, 170);
});

test('Variance Gamma method-of-moments fit returns a bounded tail-risk score', async () => {
  const { engine } = await loadModules();
  const candles = candlesFromReturns(heavyTailedReturns());
  const snapshot = engine.createDefaultEngine().evaluateAll(input(candles, candles.at(-1).openTime + 1000));
  const result = snapshot.formulas.find((item) => item.id === 'variance_gamma_process_risk_filter');
  assert.ok(result);
  assert.ok(Number.isFinite(result.raw));
  assert.ok(result.raw > 0 && result.raw < 1);
  assert.equal(result.role, 'RISK_FILTER');
});

test('Variance Gamma fails closed on short, flat, light-tail, irregular and future data', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch29Formulas(isolated);
  const now = 1_700_100_000_000;
  const short = candlesFromReturns(heavyTailedReturns(40));
  const flat = candlesFromReturns(Array(160).fill(0));
  const lightTail = candlesFromReturns(Array.from({ length: 160 }, (_, index) => index % 2 === 0 ? 0.0001 : -0.0001));
  const base = candlesFromReturns(heavyTailedReturns());
  const irregular = base.map((candle, index) => index === 100 ? { ...candle, openTime: candle.openTime + 300_000 } : candle);
  const future = input(base, base.at(-1).openTime - 1);
  for (const candles of [short, flat, lightTail, irregular, []]) {
    assert.equal(isolated.evaluateAll(input(candles, now)).formulas[0].raw, null);
  }
  assert.equal(isolated.evaluateAll(future).formulas[0].raw, null);
});
