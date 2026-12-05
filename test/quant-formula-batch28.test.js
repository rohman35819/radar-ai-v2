'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch28.ts'),
  ]);
  return { engine, batch };
}

function curve(startEquity, endEquity, now = 1_700_000_000_000) {
  return [
    { timestamp: now - 300_000, equity: startEquity },
    { timestamp: now, equity: endEquity },
  ];
}

function input(equityCurve, now = 1_700_000_000_000) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles: [],
    benchmarkCandles: [],
    ticker: null,
    orderBook: null,
    peerCandles: {},
    equityCurve,
    now,
  };
}

test('Batch 28 registers Fixed Ratio as a distinct SIZING evaluator', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH28_FORMULA_IDS], ['fixed_ratio_sizing']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch28Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIZING');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('fixed_ratio_sizing'));
  assert.equal(ids.length, 188);
  assert.equal(new Set(ids).size, 188);
});

test('Fixed Ratio applies Ryan Jones progression with an explicitly configured Delta', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({
    fixedRatioDeltaUsd: 100,
    riskBudgetFraction: 0.01,
    kellyCap: 0.25,
  }, false);
  batch.registerBatch28Formulas(isolated);
  const snapshot = isolated.evaluateAll(input(curve(10_000, 10_450)));
  const result = snapshot.formulas.find((item) => item.id === 'fixed_ratio_sizing');
  assert.ok(result);
  assert.equal(result.role, 'SIZING');
  assert.equal(result.raw, 0.02);
  assert.equal(snapshot.compositeAlphaScore, 0);
});

test('Fixed Ratio fails closed without explicit Delta and handles no-profit, losses and caps', async () => {
  const { engine, batch } = await loadModules();
  const disabled = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch28Formulas(disabled);
  assert.equal(disabled.evaluateAll(input(curve(10_000, 10_450))).formulas[0].raw, null);

  const configured = new engine.QuantFormulaEngine({
    fixedRatioDeltaUsd: 100,
    riskBudgetFraction: 0.01,
    kellyCap: 0.015,
  }, false);
  batch.registerBatch28Formulas(configured);
  assert.equal(configured.evaluateAll(input(curve(10_000, 10_050))).formulas[0].raw, 0);
  assert.equal(configured.evaluateAll(input(curve(10_000, 9_500))).formulas[0].raw, 0);
  assert.equal(configured.evaluateAll(input(curve(10_000, 12_000))).formulas[0].raw, 0.015);
});

test('Fixed Ratio rejects malformed, future and non-increasing equity timestamps', async () => {
  const { engine, batch } = await loadModules();
  const configured = new engine.QuantFormulaEngine({ fixedRatioDeltaUsd: 100 }, false);
  batch.registerBatch28Formulas(configured);
  const now = 1_700_000_000_000;
  const malformed = [{ timestamp: now - 300_000, equity: 10_000 }, { timestamp: now, equity: Number.NaN }];
  const future = [{ timestamp: now - 300_000, equity: 10_000 }, { timestamp: now + 1, equity: 10_450 }];
  const duplicate = [{ timestamp: now, equity: 10_000 }, { timestamp: now, equity: 10_450 }];
  for (const equity of [malformed, future, duplicate, []]) {
    assert.equal(configured.evaluateAll(input(equity, now)).formulas[0].raw, null);
  }
});
