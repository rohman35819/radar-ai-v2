'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch44.ts'),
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

function context(candles, returns, now) {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: [], ticker: null,
    orderBook: null, peerCandles: {}, now,
    features: { closes: candles.map((c) => c.close), logReturns: returns ?? [] },
  };
}

function isolated(engineModule, batchModule, ctx) {
  const isolatedEngine = new engineModule.QuantFormulaEngine({}, false);
  batchModule.registerBatch44Formulas(isolatedEngine);
  return isolatedEngine.evaluateAll(ctx).formulas;
}

function stationarySeries() {
  return Array.from({ length: 252 }, (_, index) => Math.log(100) + 0.02 * Math.sin(index * 0.21) + 0.01 * Math.cos(index * 0.07));
}


function structuralBreakSeries() {
  let state = 0;
  return Array.from({ length: 252 }, (_, index) => {
    const equilibrium = index < 126 ? 0 : 0.12;
    const innovation = 0.012 * Math.sin(index * 0.71) + 0.006 * Math.cos(index * 0.19) + 0.002 * Math.sin(index * 0.037);
    state = equilibrium + 0.65 * (state - equilibrium) + innovation;
    return Math.log(100) + state;
  });
}

function returnsSeries() {
  return Array.from({ length: 200 }, (_, index) => 0.0005 * Math.sin(index * 0.31) + 0.0003 * Math.cos(index * 0.11));
}

test('Batch44 registers two distinct RET evaluators without registry regression', async () => {
  const { engine, batch } = await modules();
  assert.deepEqual([...batch.BATCH44_FORMULA_IDS], [
    'zivot_andrews_stationarity_risk_filter',
    'har_realized_volatility_signal',
  ]);
  const instance = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch44Formulas(instance);
  assert.deepEqual(instance.listFormulas().map((item) => item.role), ['RISK_FILTER', 'SIGNAL']);
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 194);
  assert.equal(new Set(ids).size, 194);
  for (const id of batch.BATCH44_FORMULA_IDS) assert.ok(ids.includes(id));
});

test('Zivot-Andrews statistic is finite, bounded as score and rejects bad inputs', async () => {
  const { engine, batch } = await modules();
  const logPrices = stationarySeries();
  const statistic = batch.zivotAndrewsStatistic(logPrices);
  assert.ok(Number.isFinite(statistic));
  const shifted = batch.zivotAndrewsStatistic(logPrices.map((value) => value + 7.25));
  assert.ok(shifted !== null && Math.abs(shifted - statistic) < 1e-8, 'lagged-level t-statistic must be invariant to a constant log-price shift');
  assert.ok(Number.isFinite(batch.zivotAndrewsStatistic(structuralBreakSeries())), 'one-break stationary sample must produce a finite statistic');
  const candles = candlesFromLog(logPrices);
  const ctx = context(candles, [], candles[candles.length - 1].openTime + 300_000);
  const results = isolated(engine, batch, ctx);
  const za = results.find((item) => item.id === 'zivot_andrews_stationarity_risk_filter');
  assert.ok(za.raw !== null && za.raw >= 0 && za.raw <= 1);
  assert.equal(batch.zivotAndrewsStatistic(logPrices.slice(0, 50)), null);
  assert.equal(batch.zivotAndrewsStatistic(logPrices.map(() => 0)), null);
  assert.equal(batch.zivotAndrewsStatistic(logPrices.map((value, i) => i === 100 ? Number.NaN : value)), null);
});

test('HAR-RV forecast is positive, bounded as a signal and sign follows last return', async () => {
  const { engine, batch } = await modules();
  const returns = returnsSeries();
  const forecast = batch.harRealizedVolatility(returns);
  assert.ok(forecast !== null && Number.isFinite(forecast) && forecast > 0);
  let level = Math.log(100);
  const logPrices = returns.map((value) => { level += value; return level; });
  const candles = candlesFromLog(logPrices);
  const ctx = context(candles, returns, candles[candles.length - 1].openTime + 300_000);
  const results = isolated(engine, batch, ctx);
  const har = results.find((item) => item.id === 'har_realized_volatility_signal');
  assert.ok(har.raw !== null && har.raw >= -1 && har.raw <= 1);
  assert.equal(Math.sign(har.raw), Math.sign(returns[returns.length - 1]));
  assert.equal(batch.harRealizedVolatility(returns.slice(0, 50)), null);
  assert.equal(batch.harRealizedVolatility(returns.map((value, i) => i === 100 ? Number.NaN : value)), null);
});

test('both Batch44 formulas are deterministic on identical context', async () => {
  const { engine, batch } = await modules();
  const logPrices = stationarySeries();
  const returns = returnsSeries();
  const candles = candlesFromLog(logPrices);
  const ctx = context(candles, returns, candles[candles.length - 1].openTime + 300_000);
  const first = isolated(engine, batch, ctx);
  const second = isolated(engine, batch, ctx);
  assert.deepEqual(first.map((item) => item.raw), second.map((item) => item.raw));
});
