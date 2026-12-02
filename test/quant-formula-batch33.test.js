'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch33.ts'),
  ]);
  return { engine, batch };
}

function candlesFromReturns(returns, base = 1_700_000_000_000) {
  const candles = [{ openTime: base, open: 1, high: 1, low: 1, close: 1, volume: 1 }];
  let logPrice = 0;
  for (let i = 0; i < returns.length; i += 1) {
    logPrice += returns[i];
    const close = Math.exp(logPrice);
    const previous = candles[candles.length - 1].close;
    candles.push({
      openTime: base + (i + 1) * 300_000,
      open: previous,
      high: Math.max(previous, close),
      low: Math.min(previous, close),
      close,
      volume: 1,
    });
  }
  return candles;
}

function randomReturns(count, seed, scale = 0.01) {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  return Array.from({ length: count }, () => (random() * 2 - 1) * scale);
}

function input(candles, peerCandles, now) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles,
    benchmarkCandles: [],
    ticker: null,
    orderBook: null,
    peerCandles,
    now,
  };
}

test('Batch 33 registers Ledoit-Wolf and Copula Tail Dependence as distinct RISK_FILTERs', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH33_FORMULA_IDS], [
    'ledoit_wolf_covariance_reliability_filter',
    'copula_tail_dependence_risk_filter',
  ]);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch33Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 2);
  assert.ok(isolated.listFormulas().every((item) => item.role === 'RISK_FILTER'));
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(batch.BATCH33_FORMULA_IDS.every((id) => ids.includes(id)));
  assert.equal(ids.length, 177);
  assert.equal(new Set(ids).size, 177);
});

test('Ledoit-Wolf covariance reliability is bounded and requires at least three aligned assets', async () => {
  const { engine, batch } = await loadModules();
  const count = 800;
  const a = randomReturns(count, 101);
  const b = randomReturns(count, 202);
  const c = randomReturns(count, 303);
  const base = 1_700_000_000_000;
  const now = base + count * 300_000;
  const target = candlesFromReturns(a, base);
  const peerB = candlesFromReturns(b, base);
  const peerC = candlesFromReturns(c, base);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch33Formulas(isolated);

  const result = isolated.evaluateAll(input(target, { ETHUSDT: peerB, SOLUSDT: peerC }, now));
  const formula = result.formulas.find((item) => item.id === 'ledoit_wolf_covariance_reliability_filter');
  assert.ok(formula);
  assert.equal(formula.role, 'RISK_FILTER');
  assert.ok(Number.isFinite(formula.raw));
  assert.ok(formula.raw >= 0 && formula.raw <= 1);

  const onlyTwoAssets = isolated.evaluateAll(input(target, { ETHUSDT: peerB }, now));
  assert.equal(onlyTwoAssets.formulas.find((item) => item.id === 'ledoit_wolf_covariance_reliability_filter').raw, null);
});

test('Copula tail filter penalizes strongly co-moving tails more than independent returns', async () => {
  const { engine, batch } = await loadModules();
  const count = 800;
  const common = randomReturns(count, 404);
  const noise = randomReturns(count, 505, 0.0002);
  const independent = randomReturns(count, 606);
  const correlated = common.map((value, index) => value + (noise[index] ?? 0));
  const base = 1_700_000_000_000;
  const now = base + count * 300_000;
  const target = candlesFromReturns(common, base);
  const correlatedPeer = candlesFromReturns(correlated, base);
  const independentPeer = candlesFromReturns(independent, base);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch33Formulas(isolated);

  const correlatedScore = isolated.evaluateAll(input(target, { ETHUSDT: correlatedPeer }, now))
    .formulas.find((item) => item.id === 'copula_tail_dependence_risk_filter').raw;
  const independentScore = isolated.evaluateAll(input(target, { ETHUSDT: independentPeer }, now))
    .formulas.find((item) => item.id === 'copula_tail_dependence_risk_filter').raw;
  assert.ok(Number.isFinite(correlatedScore));
  assert.ok(Number.isFinite(independentScore));
  assert.ok(correlatedScore >= 0 && correlatedScore <= 1);
  assert.ok(independentScore >= 0 && independentScore <= 1);
  assert.ok(correlatedScore < independentScore);
});

test('Batch 33 fails closed for missing, short, flat, future and misaligned peer data', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch33Formulas(isolated);
  const count = 300;
  const base = 1_700_000_000_000;
  const now = base + count * 300_000;
  const target = candlesFromReturns(randomReturns(count, 707), base);
  const peer = candlesFromReturns(randomReturns(count, 808), base);
  const short = candlesFromReturns(randomReturns(80, 909), base);
  const flat = candlesFromReturns(new Array(count).fill(0), base);
  const mismatch = peer.map((candle, index) => index === 100
    ? { ...candle, openTime: candle.openTime + 1 }
    : candle);
  const future = peer.map((candle, index) => index === peer.length - 1
    ? { ...candle, openTime: now + 1 }
    : candle);

  const absent = isolated.evaluateAll(input(target, {}, now)).formulas;
  assert.equal(absent.find((item) => item.id === 'copula_tail_dependence_risk_filter').raw, null);
  assert.equal(absent.find((item) => item.id === 'ledoit_wolf_covariance_reliability_filter').raw, null);
  for (const invalidPeer of [short, flat, mismatch, future]) {
    const formulas = isolated.evaluateAll(input(target, { ETHUSDT: invalidPeer }, now)).formulas;
    assert.equal(formulas.find((item) => item.id === 'copula_tail_dependence_risk_filter').raw, null);
    assert.equal(formulas.find((item) => item.id === 'ledoit_wolf_covariance_reliability_filter').raw, null);
  }
});
