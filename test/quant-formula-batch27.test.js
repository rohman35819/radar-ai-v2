'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch27.ts'),
  ]);
  return { engine, batch };
}

function alignedStrategyAndBenchmark(count = 100, fixedActive = false) {
  const benchmarkCandles = [];
  const equityCurve = [];
  const start = 1_700_000_000_000;
  let benchmark = 100;
  let equity = 10_000;
  for (let index = 0; index < count; index += 1) {
    const benchmarkReturn = Math.sin(index * 0.37) * 0.0005;
    const activeReturn = fixedActive ? 0.0002 : 0.00015 + Math.cos(index * 0.71) * 0.00008;
    benchmark *= Math.exp(benchmarkReturn);
    equity *= Math.exp(benchmarkReturn + activeReturn);
    const openTime = start + index * 300_000;
    benchmarkCandles.push({
      openTime,
      open: benchmark,
      high: benchmark * 1.001,
      low: benchmark * 0.999,
      close: benchmark,
      volume: 1000 + index,
    });
    equityCurve.push({ timestamp: openTime, equity });
  }
  return { benchmarkCandles, equityCurve, now: start + (count - 1) * 300_000 + 1000 };
}

function input(data, overrides = {}) {
  return {
    symbol: 'ETHUSDT',
    timeframe: 'M5',
    candles: data.benchmarkCandles,
    benchmarkCandles: data.benchmarkCandles,
    ticker: null,
    orderBook: null,
    peerCandles: {},
    equityCurve: data.equityCurve,
    now: data.now,
    ...overrides,
  };
}

test('Batch 27 registers Information Ratio as a distinct RISK_FILTER', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH27_FORMULA_IDS], ['information_ratio_risk_filter']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch27Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'RISK_FILTER');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('information_ratio_risk_filter'));
  assert.equal(ids.length, 191);
  assert.equal(new Set(ids).size, 191);
});

test('Information Ratio uses exact-aligned strategy equity and benchmark returns', async () => {
  const { engine } = await loadModules();
  const data = alignedStrategyAndBenchmark();
  const snapshot = engine.createDefaultEngine().evaluateAll(input(data));
  const result = snapshot.formulas.find((item) => item.id === 'information_ratio_risk_filter');
  assert.ok(result);
  assert.ok(Number.isFinite(result.raw));
  assert.ok(result.raw > 0.5, 'positive active return with finite tracking error should score above neutral');
  assert.ok(result.raw <= 1);
  assert.equal(result.role, 'RISK_FILTER');
});

test('Information Ratio fails closed without real aligned equity, enough samples or finite tracking error', async () => {
  const { engine } = await loadModules();
  const data = alignedStrategyAndBenchmark();
  const noEquity = engine.createDefaultEngine().evaluateAll(input(data, { equityCurve: undefined }));
  assert.equal(noEquity.formulas.find((item) => item.id === 'information_ratio_risk_filter')?.raw, null);

  const shifted = { ...data, equityCurve: data.equityCurve.map((point) => ({ ...point, timestamp: point.timestamp + 1 })) };
  const shiftedResult = engine.createDefaultEngine().evaluateAll(input(shifted));
  assert.equal(shiftedResult.formulas.find((item) => item.id === 'information_ratio_risk_filter')?.raw, null);

  const irregular = { ...data, equityCurve: data.equityCurve.map((point, index) => index === 70 ? { ...point, timestamp: point.timestamp + 300_000 } : point) };
  const irregularResult = engine.createDefaultEngine().evaluateAll(input(irregular));
  assert.equal(irregularResult.formulas.find((item) => item.id === 'information_ratio_risk_filter')?.raw, null);

  const short = alignedStrategyAndBenchmark(30);
  const shortResult = engine.createDefaultEngine().evaluateAll(input(short));
  assert.equal(shortResult.formulas.find((item) => item.id === 'information_ratio_risk_filter')?.raw, null);

  const fixed = alignedStrategyAndBenchmark(100, true);
  const fixedResult = engine.createDefaultEngine().evaluateAll(input(fixed));
  assert.equal(fixedResult.formulas.find((item) => item.id === 'information_ratio_risk_filter')?.raw, null);
});
