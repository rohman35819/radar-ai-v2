'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch26.ts'),
  ]);
  return { engine, batch };
}

function tradeSeries(count = 180) {
  const rows = [];
  let price = 100;
  const start = 1_700_000_000_000;
  for (let index = 0; index < count; index += 1) {
    const drift = index % 3 === 0 ? -0.0007 : 0.00045;
    const noise = Math.sin(index * 1.73) * 0.00035;
    price *= Math.exp(drift + noise);
    rows.push({
      id: index + 1,
      timestamp: start + index * 1000,
      price,
      quantity: 0.5 + (index % 7) * 0.1,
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

test('Batch 26 registers three distinct trade-level RISK_FILTER evaluators', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH26_FORMULA_IDS], [
    'realized_variance_trade_risk_filter',
    'realized_semivariance_trade_risk_filter',
    'bipower_variation_trade_risk_filter',
  ]);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch26Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 3);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
  assert.equal(new Set(definitions.map((item) => item.id)).size, 3);
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  for (const id of batch.BATCH26_FORMULA_IDS) assert.ok(ids.includes(id), id);
  assert.equal(ids.length, 167);
  assert.equal(new Set(ids).size, 167);
});

test('trade-level realized variance, semivariance and bipower variation return bounded scores', async () => {
  const { engine } = await loadModules();
  const trades = tradeSeries();
  const snapshot = engine.createDefaultEngine().evaluateAll(input(trades, trades.at(-1).timestamp + 1000));
  const results = snapshot.formulas.filter((item) => item.id.startsWith('realized_') || item.id.startsWith('bipower_'));
  assert.equal(results.length, 3);
  for (const result of results) {
    assert.equal(result.role, 'RISK_FILTER');
    assert.ok(Number.isFinite(result.raw), result.id);
    assert.ok(result.raw >= 0 && result.raw <= 1, result.id);
  }
});

test('Batch 26 fails closed for missing, short, stale, malformed, duplicate and future trade inputs', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch26Formulas(isolated);
  const trades = tradeSeries();
  const now = trades.at(-1).timestamp + 1000;
  const short = tradeSeries(40);
  const malformed = trades.map((trade, index) => index === 70 ? { ...trade, price: Number.NaN } : trade);
  const duplicateId = trades.map((trade, index) => index === 70 ? { ...trade, id: 70 } : trade);
  const future = trades.map((trade, index) => index === trades.length - 1 ? { ...trade, timestamp: now + 10_000 } : trade);
  const staleNow = now + 300_000;

  for (const value of [undefined, short, malformed, duplicateId, future]) {
    const snapshot = isolated.evaluateAll(input(value, now));
    assert.ok(snapshot.formulas.every((item) => item.raw === null), 'invalid trade stream must fail closed');
  }
  const staleSnapshot = isolated.evaluateAll(input(trades, staleNow));
  assert.ok(staleSnapshot.formulas.every((item) => item.raw === null));
});
