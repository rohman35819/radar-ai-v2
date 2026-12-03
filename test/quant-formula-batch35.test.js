'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch35.ts'),
  ]);
  return { engine, batch };
}

function clusteredTrades(now = 1_700_000_000_000) {
  const start = now - 120_000;
  const events = [];
  for (let i = 0; i < 300; i += 1) {
    events.push({ timestamp: start + i * 400, isBuyerMaker: true });
  }
  for (let i = 0; i < 150; i += 1) {
    events.push({ timestamp: start + i * 400, isBuyerMaker: false });
  }
  for (let i = 0; i < 150; i += 1) {
    events.push({ timestamp: start + 110_000 + i * 60, isBuyerMaker: false });
  }
  events.sort((a, b) => a.timestamp - b.timestamp);
  return events.map((event, index) => ({
    id: index + 1,
    timestamp: event.timestamp,
    price: 60_000 + index * 0.01,
    quantity: 0.01,
    isBuyerMaker: event.isBuyerMaker,
  }));
}

function input(trades, now = 1_700_000_000_000) {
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

test('Batch 35 registers Hawkes trade flow as a distinct SIGNAL evaluator', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH35_FORMULA_IDS], ['hawkes_trade_flow_signal']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch35Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIGNAL');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('hawkes_trade_flow_signal'));
  assert.equal(ids.length, 183);
  assert.equal(new Set(ids).size, 182);
});

test('Hawkes fit responds to clustered buyer-aggressor arrivals with a positive flow signal', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch35Formulas(isolated);
  const now = 1_700_000_000_000;
  const result = isolated.evaluateAll(input(clusteredTrades(now), now)).formulas[0];
  assert.equal(result.role, 'SIGNAL');
  assert.ok(Number.isFinite(result.raw));
  assert.ok(result.raw > 0, `expected positive buyer-flow signal, received ${result.raw}`);
  assert.ok(result.raw <= 1);
});

test('Hawkes trade flow fails closed for missing, short or one-sided samples', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch35Formulas(isolated);
  const now = 1_700_000_000_000;
  const trades = clusteredTrades(now);
  assert.equal(isolated.evaluateAll(input(undefined, now)).formulas[0].raw, null);
  assert.equal(isolated.evaluateAll(input(trades.slice(0, 100), now)).formulas[0].raw, null);
  const oneSide = trades.map((trade) => ({ ...trade, isBuyerMaker: false }));
  assert.equal(isolated.evaluateAll(input(oneSide, now)).formulas[0].raw, null);
});

test('Hawkes trade flow rejects duplicate ids, reversed timestamps, future and stale events', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch35Formulas(isolated);
  const now = 1_700_000_000_000;
  const trades = clusteredTrades(now);
  const duplicate = trades.map((trade, index) => index === 20 ? { ...trade, id: 1 } : trade);
  const reversed = trades.map((trade, index) => index === 20 ? { ...trade, timestamp: trade.timestamp - 10_000 } : trade);
  const future = trades.map((trade, index) => index === trades.length - 1 ? { ...trade, timestamp: now + 10_000 } : trade);
  const stale = trades.map((trade) => ({ ...trade, timestamp: trade.timestamp - 300_000 }));
  for (const invalid of [duplicate, reversed, future, stale]) {
    assert.equal(isolated.evaluateAll(input(invalid, now)).formulas[0].raw, null);
  }
});
