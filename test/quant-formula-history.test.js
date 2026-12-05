'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function load() { return import('../supabase/functions/nexus-quant-agent/quant/quantEngine.ts'); }

function makeInput(now = 1_700_000_900_000) {
  const closes = [100, 100.5, 101.2, 100.9, 101.8, 102.1, 102.6];
  const candles = closes.map((close, index) => ({
    openTime: 1_700_000_000_000 + index * 300_000,
    open: index ? closes[index - 1] : close,
    high: close * 1.001, low: close * 0.999, close, volume: 100,
  }));
  return { symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: [],
    ticker: null, orderBook: null, peerCandles: {}, now };
}

function create(engineModule) {
  const engine = new engineModule.QuantFormulaEngine({ minSamples: 2, zWindow: 3 }, false);
  engine.registerFormula({
    id: 'history_probe', name: 'History Probe', category: 'return_momentum_volatility',
    role: 'SIGNAL', weight: 1, evaluate: (context) => context.features.logReturn,
  });
  return engine;
}

test('Quant formula history exports deterministically and hydrates only registered finite values', async () => {
  const q = await load();
  const engine = create(q);
  engine.hydrateHistory({ history_probe: [0.1, -0.2] });
  assert.deepEqual(engine.getHistory('history_probe'), [0.1, -0.2]);
  assert.deepEqual(engine.exportHistory(), { history_probe: [0.1, -0.2] });
  assert.throws(() => engine.hydrateHistory({ unknown_formula: [1] }), /FORMULA_HISTORY_UNKNOWN_ID/);
  assert.throws(() => engine.hydrateHistory({ history_probe: [1, Number.NaN] }), /FORMULA_HISTORY_SAMPLES_INVALID/);
  assert.throws(() => engine.hydrateHistory({ history_probe: [1, 2, 3, 4] }), /FORMULA_HISTORY_SAMPLES_INVALID/);
  assert.throws(() => engine.hydrateHistory([]), /FORMULA_HISTORY_INVALID/);
});

test('Quant evaluation can include the current raw sample without persisting duplicate source bars', async () => {
  const q = await load();
  const engine = create(q);
  engine.hydrateHistory({ history_probe: [0.01, 0.02] });
  const before = engine.exportHistory();
  const preview = engine.evaluateAll(makeInput(), { recordHistory: false });
  assert.equal(preview.formulas[0].samples, 3);
  assert.deepEqual(engine.exportHistory(), before);
  const committed = engine.evaluateAll(makeInput(), { recordHistory: true });
  assert.equal(committed.formulas[0].samples, 3);
  assert.equal(engine.getHistory('history_probe').length, 3);
  assert.deepEqual(engine.exportHistory(), { history_probe: engine.getHistory('history_probe') });
});

test('Quant history hydration resets missing registered formula histories', async () => {
  const q = await load();
  const engine = create(q);
  engine.hydrateHistory({ history_probe: [0.01] });
  engine.hydrateHistory({});
  assert.deepEqual(engine.getHistory('history_probe'), []);
});
