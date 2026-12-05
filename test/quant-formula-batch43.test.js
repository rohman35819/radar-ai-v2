'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch43.ts'),
  ]);
  return { engine, batch };
}

function candlesFromLog(logPrices, base = 1_700_000_000_000) {
  return logPrices.map((value, index) => {
    const close = Math.exp(value);
    return {
      openTime: base + index * 300_000,
      open: index === 0 ? close : Math.exp(logPrices[index - 1]),
      high: close * 1.0001, low: close * 0.9999, close, volume: 1,
    };
  });
}

function context(candles, now) {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: [], ticker: null,
    orderBook: null, peerCandles: {}, now,
  };
}

function evaluateFormula(engineModule, batchModule, candles, now) {
  const isolated = new engineModule.QuantFormulaEngine({}, false);
  batchModule.registerBatch43Formulas(isolated);
  return isolated.evaluateAll(context(candles, now)).formulas[0];
}

test('Batch43 registers Phillips-Perron as distinct RISK_FILTER without registry regression', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH43_FORMULA_IDS], ['phillips_perron_stationarity_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch43Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 192);
  assert.equal(new Set(ids).size, 192);
  assert.ok(ids.includes('phillips_perron_stationarity_risk_filter'));
});

test('Newey-West corrected statistic separates mean-reverting and random-walk series', async () => {
  const { batch } = await modules();
  const stationary = Array.from({ length: 252 }, (_, i) => Math.log(100) + 0.02 * Math.sin(i * 0.21) + 0.01 * Math.cos(i * 0.07));
  let walk = Math.log(100);
  const randomWalk = Array.from({ length: 252 }, (_, i) => {
    walk += 0.0004 * Math.sin(i * 0.37) + 0.0003 * Math.cos(i * 0.13);
    return walk;
  });
  const stationaryT = batch.phillipsPerronTStatistic(stationary);
  const walkT = batch.phillipsPerronTStatistic(randomWalk);
  assert.ok(Number.isFinite(stationaryT) && Number.isFinite(walkT));
  assert.ok(stationaryT < walkT, `stationary ${stationaryT} should be more negative than walk ${walkT}`);
});

test('score is bounded, deterministic and fails closed on invalid inputs', async () => {
  const { engine, batch } = await modules();
  const closes = Array.from({ length: 252 }, (_, i) => Math.log(100) + 0.02 * Math.sin(i * 0.21) + 0.01 * Math.cos(i * 0.07));
  const candles = candlesFromLog(closes);
  const now = candles[candles.length - 1].openTime + 300_000;
  const first = evaluateFormula(engine, batch, candles, now);
  const second = evaluateFormula(engine, batch, candles, now);
  assert.equal(first.id, 'phillips_perron_stationarity_risk_filter');
  assert.ok(first.raw !== null && first.raw >= 0 && first.raw <= 1);
  assert.equal(first.raw, second.raw);
  assert.equal(batch.phillipsPerronTStatistic(closes.slice(0, 50)), null);
  assert.equal(batch.phillipsPerronTStatistic(closes.map(() => 0)), null);
  assert.equal(batch.phillipsPerronTStatistic(closes.map((value, i) => i === 100 ? Number.NaN : value)), null);
  assert.equal(evaluateFormula(engine, batch, candles.slice(0, 50), now).raw, null);
  assert.equal(evaluateFormula(engine, batch, candles.map((c) => ({ ...c, close: -1 })), now).raw, null);
});
