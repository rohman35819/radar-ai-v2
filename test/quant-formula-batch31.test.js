'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch31.ts'),
  ]);
  return { engine, batch };
}

function curve(start, end, now = 1_700_000_000_000) {
  return [
    { timestamp: now - 300_000, equity: start },
    { timestamp: now, equity: end },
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

test('Batch 31 registers CPPI as a distinct SIZING evaluator', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH31_FORMULA_IDS], ['cppi_sizing']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch31Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIZING');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('cppi_sizing'));
  assert.equal(ids.length, 194);
  assert.equal(new Set(ids).size, 194);
});

test('CPPI computes the cushion-based risky allocation with explicit parameters', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({
    cppiFloorFraction: 0.8,
    cppiMultiplier: 0.5,
    kellyCap: 0.25,
  }, false);
  batch.registerBatch31Formulas(isolated);
  const snapshot = isolated.evaluateAll(input(curve(10_000, 12_000)));
  const result = snapshot.formulas.find((item) => item.id === 'cppi_sizing');
  assert.ok(result);
  assert.equal(result.role, 'SIZING');
  assert.ok(Math.abs(result.raw - (0.5 * 4_000 / 12_000)) < 1e-12);
  assert.equal(snapshot.compositeAlphaScore, 0);
});

test('CPPI fails closed without explicit parameters and respects floor and Kelly cap', async () => {
  const { engine, batch } = await loadModules();
  const disabled = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch31Formulas(disabled);
  assert.equal(disabled.evaluateAll(input(curve(10_000, 12_000))).formulas[0].raw, null);

  const configured = new engine.QuantFormulaEngine({
    cppiFloorFraction: 0.8,
    cppiMultiplier: 3,
    kellyCap: 0.2,
  }, false);
  batch.registerBatch31Formulas(configured);
  assert.equal(configured.evaluateAll(input(curve(10_000, 7_500))).formulas[0].raw, 0);
  assert.equal(configured.evaluateAll(input(curve(10_000, 12_000))).formulas[0].raw, 0.2);
});

test('CPPI rejects malformed, future and non-increasing equity points', async () => {
  const { engine, batch } = await loadModules();
  const configured = new engine.QuantFormulaEngine({
    cppiFloorFraction: 0.8,
    cppiMultiplier: 2,
  }, false);
  batch.registerBatch31Formulas(configured);
  const now = 1_700_000_000_000;
  const malformed = [{ timestamp: now - 300_000, equity: 10_000 }, { timestamp: now, equity: Number.NaN }];
  const future = [{ timestamp: now - 300_000, equity: 10_000 }, { timestamp: now + 1, equity: 12_000 }];
  const duplicate = [{ timestamp: now, equity: 10_000 }, { timestamp: now, equity: 12_000 }];
  for (const equity of [malformed, future, duplicate, []]) {
    assert.equal(configured.evaluateAll(input(equity, now)).formulas[0].raw, null);
  }
});
