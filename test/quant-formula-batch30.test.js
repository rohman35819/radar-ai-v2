'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch30.ts'),
  ]);
  return { engine, batch };
}

function tradeSeries(count = 180) {
  const rows = [];
  let price = 100;
  const start = 1_700_000_000_000;
  for (let index = 0; index < count; index += 1) {
    let value = Math.sin(index * 1.73) * 0.00025 + (index % 3 === 0 ? 0.0003 : -0.0001);
    if (index % 47 === 0) value += 0.0015;
    if (index % 47 === 23) value -= 0.0015;
    price *= Math.exp(value);
    rows.push({
      id: index + 1,
      timestamp: start + index * 1000,
      price,
      quantity: 0.5 + (index % 5) * 0.2,
      isBuyerMaker: index % 2 === 0,
    });
  }
  return rows;
}

function input(trades, now) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles: [],
    benchmarkCandles: [],
    ticker: null,
    orderBook: null,
    peerCandles: {},
    trades,
    now,
  };
}

test('Batch 30 registers three distinct trade-level RISK_FILTER evaluators', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH30_FORMULA_IDS], [
    'two_scale_realized_variance_risk_filter',
    'realized_kernel_risk_filter',
    'bns_jump_test_risk_filter',
  ]);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch30Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 3);
  assert.ok(isolated.listFormulas().every((item) => item.role === 'RISK_FILTER'));
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  for (const id of batch.BATCH30_FORMULA_IDS) assert.ok(ids.includes(id), id);
  assert.equal(ids.length, 188);
  assert.equal(new Set(ids).size, 188);
});

test('TSRV, Bartlett realized kernel and BNS jump test produce bounded finite risk scores', async () => {
  const { engine, batch } = await loadModules();
  const trades = tradeSeries();
  const snapshot = engine.createDefaultEngine().evaluateAll(input(trades, trades.at(-1).timestamp + 1000));
  const results = snapshot.formulas.filter((item) => batch.BATCH30_FORMULA_IDS.includes(item.id));
  assert.equal(results.length, 3);
  for (const result of results) {
    assert.equal(result.role, 'RISK_FILTER');
    assert.ok(Number.isFinite(result.raw), result.id);
    assert.ok(result.raw >= 0 && result.raw <= 1, result.id);
  }
});

test('Batch 30 fails closed on missing, short, stale, malformed, duplicate and future trade inputs', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch30Formulas(isolated);
  const trades = tradeSeries();
  const now = trades.at(-1).timestamp + 1000;
  const short = tradeSeries(60);
  const malformed = trades.map((trade, index) => index === 80 ? { ...trade, quantity: Number.NaN } : trade);
  const duplicate = trades.map((trade, index) => index === 80 ? { ...trade, id: 80 } : trade);
  const future = trades.map((trade, index) => index === trades.length - 1 ? { ...trade, timestamp: now + 6000 } : trade);
  for (const value of [undefined, short, malformed, duplicate, future]) {
    assert.ok(isolated.evaluateAll(input(value, now)).formulas.every((item) => item.raw === null));
  }
  assert.ok(isolated.evaluateAll(input(trades, now + 300_000)).formulas.every((item) => item.raw === null));
});
