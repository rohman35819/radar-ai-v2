'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch25.ts'),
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

function input(candles, overrides = {}) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles,
    benchmarkCandles: candles,
    ticker: null,
    orderBook: null,
    peerCandles: {},
    now: 1_700_100_000_000,
    ...overrides,
  };
}

function seededReturns(count = 180, drift = 0.0003) {
  const values = [];
  let seed = 9127;
  for (let index = 0; index < count; index += 1) {
    seed = (1664525 * seed + 1013904223) % 4_294_967_296;
    const noise = (seed / 4_294_967_296 - 0.5) * 0.001;
    values.push(drift + noise);
  }
  return values;
}

test('Batch 25 registers distinct GBM and fixed-fractional formulas with catalogue roles', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH25_FORMULA_IDS], [
    'geometric_brownian_motion_signal',
    'fixed_fractional_sizing',
  ]);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch25Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.deepEqual(definitions.map((item) => item.role), ['SIGNAL', 'SIZING']);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 2);
  const defaults = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  for (const id of batch.BATCH25_FORMULA_IDS) assert.ok(defaults.includes(id), id);
  assert.equal(defaults.length, 180);
  assert.equal(new Set(defaults).size, 180);
});

test('GBM estimates a bounded drift signal from strictly timestamped log returns', async () => {
  const { engine } = await loadModules();
  const snapshot = engine.createDefaultEngine().evaluateAll(input(candlesFromReturns(seededReturns())));
  const result = snapshot.formulas.find((item) => item.id === 'geometric_brownian_motion_signal');
  assert.ok(result);
  assert.ok(Number.isFinite(result.raw));
  assert.ok(result.normalized >= -1 && result.normalized <= 1);
});

test('fixed fractional sizing returns configured equity-risk budget, capped and separate from alpha', async () => {
  const { engine } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({ riskBudgetFraction: 0.02, kellyCap: 0.25 }, false);
  const batch = await import('../src/quant/quantFormulaBatch25.ts');
  batch.registerBatch25Formulas(isolated);
  const sizingDefinition = isolated.listFormulas().find((item) => item.id === 'fixed_fractional_sizing');
  assert.ok(sizingDefinition);
  const sizingOnly = new engine.QuantFormulaEngine({ riskBudgetFraction: 0.02, kellyCap: 0.25 }, false);
  sizingOnly.registerFormula(sizingDefinition);
  const snapshot = sizingOnly.evaluateAll(input(candlesFromReturns(seededReturns())));
  const result = snapshot.formulas.find((item) => item.id === 'fixed_fractional_sizing');
  assert.ok(result);
  assert.equal(result.role, 'SIZING');
  assert.equal(result.raw, 0.02);
  assert.equal(snapshot.compositeAlphaScore, 0);
});

test('Batch 25 fails closed on insufficient, flat, malformed, irregular and future data', async () => {
  const { engine } = await loadModules();
  const batch = await import('../src/quant/quantFormulaBatch25.ts');
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch25Formulas(isolated);
  const base = candlesFromReturns(seededReturns());
  const short = candlesFromReturns(seededReturns(20));
  const flat = candlesFromReturns(Array(100).fill(0));
  const malformed = base.map((candle, index) => index === 20 ? { ...candle, close: Number.NaN } : candle);
  const irregular = base.map((candle, index) => ({ ...candle, openTime: candle.openTime + (index > 80 ? 300_000 : 0) }));
  const future = input(base, { now: base[base.length - 1].openTime - 1 });
  for (const candles of [short, flat, malformed, irregular, []]) {
    const snapshot = isolated.evaluateAll(input(candles));
    assert.ok(snapshot.formulas.every((item) => item.raw === null || item.id === 'fixed_fractional_sizing'));
  }
  const futureSnapshot = isolated.evaluateAll(future);
  assert.equal(futureSnapshot.formulas.find((item) => item.id === 'geometric_brownian_motion_signal')?.raw, null);
});
