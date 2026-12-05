'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch34.ts'),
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

function commonFactorPanel(count, base) {
  const common = randomReturns(count, 0x12345678);
  common[count - 1] = 0.012;
  const peers = {};
  for (let asset = 1; asset <= 3; asset += 1) {
    const noise = randomReturns(count, 0x1000 + asset, 0.001);
    const values = common.map((value, index) => value * (0.75 + asset * 0.05) + (noise[index] ?? 0));
    peers[`ASSET${asset}USDT`] = candlesFromReturns(values, base);
  }
  return { target: candlesFromReturns(common, base), peers };
}

test('Batch 34 registers PCA and Marchenko-Pastur as distinct formula roles', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH34_FORMULA_IDS], [
    'pca_market_factor_signal',
    'marchenko_pastur_denoising_risk_filter',
  ]);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch34Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 2);
  assert.deepEqual(isolated.listFormulas().map((item) => item.role), ['SIGNAL', 'RISK_FILTER']);
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(batch.BATCH34_FORMULA_IDS.every((id) => ids.includes(id)));
  assert.equal(ids.length, 188);
  assert.equal(new Set(ids).size, 188);
});

test('PCA factor signal detects a positive common-factor shock', async () => {
  const { engine, batch } = await loadModules();
  const count = 1_000;
  const base = 1_700_000_000_000;
  const { target, peers } = commonFactorPanel(count, base);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch34Formulas(isolated);
  const snapshot = isolated.evaluateAll(input(target, peers, base + count * 300_000));
  const formula = snapshot.formulas.find((item) => item.id === 'pca_market_factor_signal');
  assert.ok(formula);
  assert.equal(formula.role, 'SIGNAL');
  assert.ok(Number.isFinite(formula.raw));
  assert.ok(formula.raw > 0.5, `expected positive common-factor shock, received ${formula.raw}`);
  assert.ok(formula.raw <= 1);
});

test('Marchenko-Pastur denoising identifies common-factor eigenvariance', async () => {
  const { engine, batch } = await loadModules();
  const count = 1_000;
  const base = 1_700_000_000_000;
  const common = commonFactorPanel(count, base);
  const independent = {
    target: candlesFromReturns(randomReturns(count, 111), base),
    peers: {
      ETHUSDT: candlesFromReturns(randomReturns(count, 222), base),
      SOLUSDT: candlesFromReturns(randomReturns(count, 333), base),
      BNBUSDT: candlesFromReturns(randomReturns(count, 444), base),
    },
  };
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch34Formulas(isolated);
  const score = (panel) => isolated.evaluateAll(input(panel.target, panel.peers, base + count * 300_000))
    .formulas.find((item) => item.id === 'marchenko_pastur_denoising_risk_filter').raw;
  const commonScore = score(common);
  const independentScore = score(independent);
  assert.ok(Number.isFinite(commonScore));
  assert.ok(Number.isFinite(independentScore));
  assert.ok(commonScore >= 0 && commonScore <= 1);
  assert.ok(independentScore >= 0 && independentScore <= 1);
  assert.ok(commonScore > independentScore);
});

test('Batch 34 fails closed for missing, short, flat, future and misaligned multi-asset inputs', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch34Formulas(isolated);
  const count = 300;
  const base = 1_700_000_000_000;
  const now = base + count * 300_000;
  const target = candlesFromReturns(randomReturns(count, 555), base);
  const peerA = candlesFromReturns(randomReturns(count, 666), base);
  const peerB = candlesFromReturns(randomReturns(count, 777), base);
  const short = candlesFromReturns(randomReturns(80, 888), base);
  const flat = candlesFromReturns(new Array(count).fill(0), base);
  const mismatch = peerA.map((candle, index) => index === 100
    ? { ...candle, openTime: candle.openTime + 1 }
    : candle);
  const future = peerA.map((candle, index) => index === peerA.length - 1
    ? { ...candle, openTime: now + 1 }
    : candle);

  const noPeers = isolated.evaluateAll(input(target, {}, now)).formulas;
  assert.equal(noPeers.find((item) => item.id === 'pca_market_factor_signal').raw, null);
  assert.equal(noPeers.find((item) => item.id === 'marchenko_pastur_denoising_risk_filter').raw, null);

  const insufficientAssets = isolated.evaluateAll(input(target, { ETHUSDT: peerA }, now)).formulas;
  assert.equal(insufficientAssets.find((item) => item.id === 'pca_market_factor_signal').raw, null);

  for (const invalid of [short, flat, mismatch, future]) {
    const formulas = isolated.evaluateAll(input(target, { ETHUSDT: invalid, SOLUSDT: peerB }, now)).formulas;
    assert.equal(formulas.find((item) => item.id === 'pca_market_factor_signal').raw, null);
    assert.equal(formulas.find((item) => item.id === 'marchenko_pastur_denoising_risk_filter').raw, null);
  }
});
