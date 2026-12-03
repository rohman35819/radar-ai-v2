'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const [engine, batch] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFormulaBatch32.ts'),
  ]);
  return { engine, batch };
}

function candlesFromReturns(returns, base = 1_700_000_000_000) {
  const candles = [];
  let logPrice = 0;
  candles.push({ openTime: base, open: 1, high: 1, low: 1, close: 1, volume: 1 });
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

function makeRandomReturns(count, seed) {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  return Array.from({ length: count }, () => (random() * 2 - 1) * 0.012);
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

test('Batch 32 registers Transfer Entropy as a distinct directional SIGNAL', async () => {
  const { engine, batch } = await loadModules();
  assert.deepEqual([...batch.BATCH32_FORMULA_IDS], ['transfer_entropy_directional_signal']);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch32Formulas(isolated);
  assert.equal(isolated.listFormulas().length, 1);
  assert.equal(isolated.listFormulas()[0].role, 'SIGNAL');
  const ids = engine.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.ok(ids.includes('transfer_entropy_directional_signal'));
  assert.equal(ids.length, 185);
  assert.equal(new Set(ids).size, 185);
});

test('Transfer Entropy detects a synthetic peer-to-target information lead', async () => {
  const { engine, batch } = await loadModules();
  const count = 1_200;
  const peerReturns = makeRandomReturns(count, 0x1234abcd);
  const targetReturns = new Array(count);
  let state = 0x76543210;
  const noise = () => {
    state = (Math.imul(1_103_515_245, state) + 12_345) >>> 0;
    return (state / 4_294_967_296 - 0.5) * 0.001;
  };
  targetReturns[0] = noise();
  for (let i = 1; i < count; i += 1) targetReturns[i] = (peerReturns[i - 1] ?? 0) * 0.9 + noise();
  peerReturns[count - 1] = 0.01;

  const base = 1_700_000_000_000;
  const target = candlesFromReturns(targetReturns, base);
  const peer = candlesFromReturns(peerReturns, base);
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch32Formulas(isolated);
  const result = isolated.evaluateAll(input(target, { ETHUSDT: peer }, base + count * 300_000));
  const formula = result.formulas.find((item) => item.id === 'transfer_entropy_directional_signal');
  assert.ok(formula);
  assert.equal(formula.role, 'SIGNAL');
  assert.ok(Number.isFinite(formula.raw));
  assert.ok(formula.raw > 0.5, `expected positive peer-to-target lead, received ${formula.raw}`);
  assert.ok(formula.raw <= 1);
});

test('Transfer Entropy is neutral or unavailable for independent, absent and insufficient peer data', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch32Formulas(isolated);
  const base = 1_700_000_000_000;
  const target = candlesFromReturns(makeRandomReturns(400, 11), base);
  const peer = candlesFromReturns(makeRandomReturns(400, 22), base);
  const now = base + 400 * 300_000;
  const noPeer = isolated.evaluateAll(input(target, {}, now)).formulas[0].raw;
  const independent = isolated.evaluateAll(input(target, { ETHUSDT: peer }, now)).formulas[0].raw;
  const shortTarget = candlesFromReturns(makeRandomReturns(80, 33), base);
  const shortPeer = candlesFromReturns(makeRandomReturns(80, 44), base);
  const insufficient = isolated.evaluateAll(input(shortTarget, { ETHUSDT: shortPeer }, base + 80 * 300_000)).formulas[0].raw;
  assert.equal(noPeer, null);
  assert.ok(independent === null || (Number.isFinite(independent) && Math.abs(independent) <= 1));
  assert.equal(insufficient, null);
});

test('Transfer Entropy rejects timestamp gaps, mismatched peer clocks and future candles', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch32Formulas(isolated);
  const base = 1_700_000_000_000;
  const target = candlesFromReturns(makeRandomReturns(300, 1), base);
  const peer = candlesFromReturns(makeRandomReturns(300, 2), base);
  const now = base + 300 * 300_000;

  const mismatched = peer.map((candle, index) => index === 150
    ? { ...candle, openTime: candle.openTime + 1 }
    : candle);
  const irregular = target.map((candle, index) => index === 150
    ? { ...candle, openTime: candle.openTime + 300_000 }
    : candle);
  const future = peer.map((candle, index) => index === peer.length - 1
    ? { ...candle, openTime: now + 1 }
    : candle);

  assert.equal(isolated.evaluateAll(input(target, { ETHUSDT: mismatched }, now)).formulas[0].raw, null);
  assert.equal(isolated.evaluateAll(input(irregular, { ETHUSDT: peer }, now)).formulas[0].raw, null);
  assert.equal(isolated.evaluateAll(input(target, { ETHUSDT: future }, now)).formulas[0].raw, null);
});

test('Transfer Entropy fails closed for flat series and duplicate timestamps', async () => {
  const { engine, batch } = await loadModules();
  const isolated = new engine.QuantFormulaEngine({}, false);
  batch.registerBatch32Formulas(isolated);
  const base = 1_700_000_000_000;
  const flat = candlesFromReturns(new Array(300).fill(0), base);
  const target = candlesFromReturns(makeRandomReturns(300, 7), base);
  const duplicate = target.map((candle, index) => index === 100
    ? { ...candle, openTime: target[index - 1].openTime }
    : candle);
  assert.equal(isolated.evaluateAll(input(flat, { ETHUSDT: target }, base + 300 * 300_000)).formulas[0].raw, null);
  assert.equal(isolated.evaluateAll(input(target, { ETHUSDT: duplicate }, base + 300 * 300_000)).formulas[0].raw, null);
});
