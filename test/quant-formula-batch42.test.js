'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch42.ts'),
  ]);
  return { engine, batch };
}

const BASE = 1_700_000_000_000;
const INTERVAL = 300_000;
const COUNT = 256;

function candlesFromReturns(returns, base = BASE) {
  const closes = [100];
  for (const value of returns) {
    const previous = closes[closes.length - 1];
    closes.push(previous * Math.exp(value));
  }
  return closes.map((close, index) => ({
    openTime: base + index * INTERVAL,
    open: index === 0 ? close : closes[index - 1],
    high: close * 1.0001,
    low: close * 0.9999,
    close,
    volume: 1,
  }));
}

function syntheticReturns() {
  return Array.from({ length: COUNT }, (_, index) =>
    0.0004 * Math.sin(index * 0.41) + 0.00025 * Math.cos(index * 0.13));
}

function input(targetCandles, peerCandles, now = BASE + COUNT * INTERVAL) {
  return {
    symbol: 'TESTUSDT',
    timeframe: 'M5',
    candles: targetCandles,
    benchmarkCandles: [],
    ticker: null,
    orderBook: null,
    peerCandles: peerCandles ? { BTCUSDT: peerCandles } : {},
    now,
  };
}

function evaluateFormula(engineModule, batchModule, formulaId, context) {
  const isolated = new engineModule.QuantFormulaEngine({}, false);
  batchModule.registerBatch42Formulas(isolated);
  return isolated.evaluateAll(context).formulas.find((item) => item.id === formulaId);
}

test('Batch 42 registers two distinct SIZING evaluators without changing the existing registry', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH42_FORMULA_IDS], [
    'total_least_squares_hedge_ratio_sizing',
    'rolling_beta_hedge_ratio_sizing',
  ]);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch42Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 2);
  assert.deepEqual(isolated.listFormulas().map((item) => item.role), ['SIZING', 'SIZING']);
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(ids.length, 197);
  assert.equal(new Set(ids).size, 197);
  for (const id of batch.BATCH42_FORMULA_IDS) assert.ok(ids.includes(id));
});

test('Total least squares corrects OLS attenuation when both pair series contain noise', async () => {
  const { batch } = await loadModules();
  const trueX = Array.from({ length: 400 }, (_, index) => Math.sin(index * 0.17) * 2);
  const noiseX = Array.from({ length: 400 }, (_, index) => Math.cos(index * 0.53) * 0.45);
  const noiseY = Array.from({ length: 400 }, (_, index) => Math.sin(index * 0.71) * 0.45);
  const peer = trueX.map((value, index) => value + (noiseX[index] ?? 0));
  const target = trueX.map((value, index) => 1.5 * value + (noiseY[index] ?? 0));
  const ols = batch.olsSlope(peer, target);
  const tls = batch.tlsSlope(peer, target);
  assert.ok(ols !== null && tls !== null);
  assert.ok(Math.abs(tls - 1.5) < Math.abs(ols - 1.5), `TLS ${tls} should beat OLS ${ols}`);
  assert.ok(Math.abs(tls - 1.5) < 0.25);
  assert.equal(batch.hedgeMagnitude(tls), Math.abs(tls) / (1 + Math.abs(tls)));
});

test('Rolling beta uses only the last 60 aligned returns and is non-directional', async () => {
  const { engine, batch } = await loadModules();
  const returns = syntheticReturns();
  const peerReturns = returns.slice();
  const targetReturns = returns.map((value, index) => index >= COUNT - 60 ? 1.5 * value : 0.25 * value);
  const context = input(candlesFromReturns(targetReturns), candlesFromReturns(peerReturns));
  const id = 'rolling_beta_hedge_ratio_sizing';
  const result = evaluateFormula(engine, batch, id, context);
  assert.ok(result);
  assert.equal(result.role, 'SIZING');
  assert.ok(Math.abs(result.raw - 0.6) < 1e-9, `expected 0.6, got ${result.raw}`);
  assert.ok(result.raw >= 0 && result.raw <= 1);

  const inverted = candlesFromReturns(targetReturns.map((value) => -value));
  const invertedResult = evaluateFormula(engine, batch, id, input(inverted, candlesFromReturns(peerReturns)));
  assert.ok(invertedResult);
  assert.ok(Math.abs(invertedResult.raw - result.raw) < 1e-9);
});

test('Both Batch 42 formulas fail closed on missing, misaligned, future, duplicate and flat data', async () => {
  const { engine, batch } = await loadModules();
  const returns = syntheticReturns();
  const peer = candlesFromReturns(returns);
  const target = candlesFromReturns(returns.map((value) => 1.2 * value));
  const ids = batch.BATCH42_FORMULA_IDS;

  for (const id of ids) {
    assert.equal(evaluateFormula(engine, batch, id, input(target, null))?.raw, null);
    assert.equal(evaluateFormula(engine, batch, id, input(target, peer, BASE))?.raw, null);
    assert.equal(evaluateFormula(engine, batch, id, input(target, peer.slice(1)))?.raw, null);
    assert.equal(evaluateFormula(engine, batch, id, input(target, peer.slice(0, 40)))?.raw, null);
    assert.equal(evaluateFormula(engine, batch, id, input(candlesFromReturns(returns.map(() => 0)), peer))?.raw, null);
    const duplicated = peer.slice();
    duplicated[10] = { ...duplicated[10], openTime: duplicated[9].openTime };
    assert.equal(evaluateFormula(engine, batch, id, input(target, duplicated))?.raw, null);
  }
});

test('Batch 42 formulas are deterministic and remain inside the SIZING band', async () => {
  const { engine, batch } = await loadModules();
  const returns = syntheticReturns();
  const context = input(
    candlesFromReturns(returns.map((value) => 1.3 * value)),
    candlesFromReturns(returns),
  );
  for (const id of batch.BATCH42_FORMULA_IDS) {
    const first = evaluateFormula(engine, batch, id, context);
    const second = evaluateFormula(engine, batch, id, context);
    assert.equal(first.raw, second.raw);
    assert.ok(first.raw !== null && first.raw >= 0 && first.raw <= 1);
    assert.equal(first.normalized, first.raw);
  }
});
