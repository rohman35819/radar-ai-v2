'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function candles(base, amplitude, seed) {
  const rows = [];
  let price = base;
  for (let i = 0; i < 140; i += 1) {
    const wave = Math.sin((i + seed) / 6) * amplitude;
    const open = price;
    const close = base + wave + (i % 7) * amplitude * 0.13;
    const high = Math.max(open, close) + amplitude * 0.4;
    const low = Math.min(open, close) - amplitude * 0.4;
    rows.push({ openTime: i * 300000, open, high, low, close, volume: 10 + (i % 5) });
    price = close;
  }
  return rows;
}
const btc = candles(60000, 120, 0);
const eth = candles(3000, 9, 2);

test('BT-01: BTCUSDT never uses BTCUSDT as benchmark or peer', () => {
  return import('../src/quant/benchmark-input.mts').then(({ selectExternalBenchmark }) => {
    const selected = selectExternalBenchmark({ symbol: 'BTCUSDT', series: { BTCUSDT: btc, ETHUSDT: eth } });
    assert.ok(selected);
    assert.equal(selected.benchmarkSymbol, 'ETHUSDT');
    assert.equal(selected.benchmarkCandles, eth);
    assert.deepEqual(Object.keys(selected.peerCandles), ['ETHUSDT']);
    assert.equal(selected.selfExcluded, true);
    assert.equal(selected.source, 'external-benchmark-v1');
  });
});

test('BT-02: BTC is the benchmark for non-BTC targets; all self series are excluded', () => {
  return import('../src/quant/benchmark-input.mts').then(({ selectExternalBenchmark }) => {
    const selected = selectExternalBenchmark({ symbol: 'SOLUSDT', series: { ETHUSDT: eth, SOLUSDT: btc, BTCUSDT: btc } });
    assert.ok(selected);
    assert.equal(selected.benchmarkSymbol, 'BTCUSDT');
    assert.deepEqual(Object.keys(selected.peerCandles), ['BTCUSDT', 'ETHUSDT']);
    assert.equal(selected.selfExcluded, true);
  });
});

test('BT-03: no external series or invalid input fails closed', () => {
  return import('../src/quant/benchmark-input.mts').then(({ selectExternalBenchmark }) => {
    assert.equal(selectExternalBenchmark({ symbol: 'BTCUSDT', series: { BTCUSDT: btc } }), null);
    assert.equal(selectExternalBenchmark({ symbol: 'BTCUSDT', series: { ETHUSDT: [] } }), null);
    assert.equal(selectExternalBenchmark(null), null);
    assert.equal(selectExternalBenchmark({ symbol: 'not-a-symbol', series: { ETHUSDT: eth } }), null);
  });
});

test('BT-04: browser and Edge benchmark selectors are byte-identical in behaviour', async () => {
  const [source, edge] = await Promise.all([
    import('../src/quant/benchmark-input.mts'),
    import('../supabase/functions/nexus-quant-agent/quant/benchmark-input.mts'),
  ]);
  const cases = [
    { symbol: 'BTCUSDT', series: { BTCUSDT: btc, ETHUSDT: eth } },
    { symbol: 'ETHUSDT', series: { BTCUSDT: btc, ETHUSDT: eth } },
    { symbol: 'SOLUSDT', series: { BTCUSDT: btc, ETHUSDT: eth, SOLUSDT: btc } },
    { symbol: 'BTCUSDT', series: { BTCUSDT: btc } },
  ];
  for (const input of cases) {
    const a = source.selectExternalBenchmark(input);
    const b = edge.selectExternalBenchmark(input);
    assert.deepEqual(b, a);
  }
});

test('BT-05: self-benchmark pins correlation risk filters to zero; external benchmark does not', async () => {
  const { createDefaultEngine } = await import('../src/quant/quantEngine.ts');
  const { selectExternalBenchmark } = await import('../src/quant/benchmark-input.mts');
  const input = { symbol: 'BTCUSDT', timeframe: 'M5', candles: btc, ticker: { symbol: 'BTCUSDT', bidPrice: 60000, bidQty: 2, askPrice: 60000.02, askQty: 2 },
    orderBook: { bids: [{ price: 59999, qty: 2 }], asks: [{ price: 60001, qty: 2 }] }, now: btc.at(-1).openTime + 300000 };
  const evaluate = (benchmarkCandles, peerCandles) => createDefaultEngine().evaluateAll({
    ...input, benchmarkCandles, peerCandles,
  });
  const self = evaluate(btc, { BTCUSDT: btc, ETHUSDT: eth });
  const selected = selectExternalBenchmark({ symbol: 'BTCUSDT', series: { BTCUSDT: btc, ETHUSDT: eth } });
  const external = evaluate(selected.benchmarkCandles, selected.peerCandles);
  const ids = ['rolling_correlation_risk_filter', 'distance_correlation_risk_filter', 'mutual_information_risk_filter'];
  for (const id of ids) {
    const before = self.formulas.find((f) => f.id === id);
    const after = external.formulas.find((f) => f.id === id);
    assert.ok(before && after, `${id} must be registered`);
    assert.ok(before.raw !== null && Math.abs(before.raw) < 1e-9,
      `${id} is degenerate against self-benchmark (raw=${before.raw})`);
    assert.ok(after.raw !== null && after.raw > 1e-9,
      `${id} must be evaluable against an external benchmark (raw=${after.raw})`);
  }
});

test('BT-06: all three Quant consumers select external benchmarks; no stale 250-candle fetch', () => {
  const agent = read('supabase/functions/nexus-quant-agent/index.ts');
  const cycle = read('scripts/ict-quant-paper-cycle.mjs');
  const paper = read('scripts/paper-mvp.mjs');
  for (const [name, source] of [['edge', agent], ['cycle', cycle], ['paper', paper]]) {
    assert.match(source, /selectExternalBenchmark/, `${name} must select an external benchmark`);
    assert.doesNotMatch(source, /benchmarkCandles:\s*btc\b/, `${name} must not use self as benchmark`);
  }
  assert.match(cycle, /const CANDLE_FETCH_LIMIT = 300;/);
  assert.doesNotMatch(cycle, /slice\(-250\)|limit = 250|limit=250/);
  assert.match(cycle, /result\.slice\(-CANDLE_FETCH_LIMIT\)/);
  assert.match(agent, /QUANT_EXTERNAL_BENCHMARK_UNAVAILABLE/);
});
