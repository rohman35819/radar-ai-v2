'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch24.ts'),
  ]);
  return { engine, batch };
}

function candlesFromReturns(returns) {
  const rows = [];
  let close = 100;
  const start = 1_700_000_000_000;
  rows.push({
    openTime: start, open: close, high: close * 1.001,
    low: close * 0.999, close, volume: 1000,
  });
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

function input(candles) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles,
    benchmarkCandles: candles,
    ticker: null,
    orderBook: null,
    peerCandles: {},
    now: 1_700_100_000_000,
  };
}

function vasicekReturns(count = 160) {
  const values = [];
  let state = 0;
  let seed = 42;
  for (let index = 0; index < count; index += 1) {
    seed = (1664525 * seed + 1013904223) % 4_294_967_296;
    const noise = (seed / 4_294_967_296 - 0.5) * 0.002;
    state = 0.00005 + 0.65 * (state - 0.00005) + noise;
    values.push(state);
  }
  return values;
}

function jumpReturns(count = 160) {
  const values = [];
  const jumpMap = new Map([
    [15, 0.025], [31, -0.026], [47, 0.024], [63, -0.025],
    [79, 0.027], [95, -0.024], [111, 0.026], [127, -0.027],
  ]);
  for (let index = 0; index < count; index += 1) {
    values.push(jumpMap.get(index) ?? (Math.sin(index * 1.71) * 0.0004 + Math.cos(index * 0.31) * 0.0002));
  }
  return values;
}

test('batch 24 registers Vasicek, Merton and Kou with catalogue roles', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH24_FORMULA_IDS], [
    'vasicek_model_signal',
    'merton_jump_diffusion_risk_filter',
    'kou_double_exponential_jump_risk_filter',
  ]);

  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch24Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 3);
  assert.deepEqual(definitions.map((item) => item.id), [...batch.BATCH24_FORMULA_IDS]);
  assert.deepEqual(definitions.map((item) => item.role), ['SIGNAL', 'RISK_FILTER', 'RISK_FILTER']);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 3);

  const defaultIds = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  for (const id of batch.BATCH24_FORMULA_IDS) assert.ok(defaultIds.includes(id), id);
  assert.equal(defaultIds.length, 200);
  assert.equal(new Set(defaultIds).size, 200);
});

test('Vasicek uses a stable AR(1) return fit and returns a bounded next-step signal', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch24Formulas(isolated);
  const snapshot = isolated.evaluateAll(input(candlesFromReturns(vasicekReturns())));
  const result = snapshot.formulas.find((item) => item.id === 'vasicek_model_signal');
  assert.ok(result);
  assert.notEqual(result.raw, null);
  assert.ok(Number.isFinite(result.raw));
  assert.ok(result.normalized >= -1 && result.normalized <= 1);
});

test('Merton and Kou estimate distinct jump-tail variance risk from observed returns', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch24Formulas(isolated);
  const snapshot = isolated.evaluateAll(input(candlesFromReturns(jumpReturns())));
  const byId = new Map(snapshot.formulas.map((item) => [item.id, item]));
  for (const id of ['merton_jump_diffusion_risk_filter', 'kou_double_exponential_jump_risk_filter']) {
    const result = byId.get(id);
    assert.ok(result);
    assert.notEqual(result.raw, null, id);
    assert.ok(Number.isFinite(result.raw), id);
    assert.ok(result.raw >= 0 && result.raw <= 1, id);
    assert.ok(result.normalized >= 0 && result.normalized <= 1, id);
  }
  assert.notEqual(
    byId.get('merton_jump_diffusion_risk_filter').raw,
    byId.get('kou_double_exponential_jump_risk_filter').raw,
    'normal and asymmetric double-exponential jump assumptions should not be aliases',
  );
});

test('batch 24 rejects future-dated candles and invalid evaluation time', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch24Formulas(isolated);
  const candles = candlesFromReturns(vasicekReturns());
  const futureTime = candles[candles.length - 1].openTime;
  for (const now of [futureTime - 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const snapshot = isolated.evaluateAll({ ...input(candles), now });
    for (const result of snapshot.formulas) {
      assert.equal(result.raw, null, result.id);
    }
  }
});

test('batch 24 fails closed on short, flat, malformed and irregularly spaced candles', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch24Formulas(isolated);
  const short = candlesFromReturns(vasicekReturns(20));
  const flat = candlesFromReturns(Array(100).fill(0));
  const irregular = candlesFromReturns(vasicekReturns()).map((candle, index) => ({
    ...candle,
    openTime: candle.openTime + (index > 80 ? 300_000 : 0),
  }));
  const malformed = candlesFromReturns(vasicekReturns()).map((candle, index) => (
    index === 50 ? { ...candle, close: Number.NaN } : candle
  ));

  for (const candles of [short, flat, irregular, malformed, []]) {
    const snapshot = isolated.evaluateAll(input(candles));
    for (const result of snapshot.formulas) {
      assert.equal(result.raw, null, result.id);
      assert.ok(Number.isFinite(result.normalized), result.id);
    }
  }
});
