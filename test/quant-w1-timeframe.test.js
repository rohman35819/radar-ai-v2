'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('W1-01: browser and Edge engines register identical timeframe contracts including W1', async () => {
  const [source, edge] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../supabase/functions/nexus-quant-agent/quant/quantEngine.ts'),
  ]);
  for (const [name, mod] of [['browser', source], ['edge', edge]]) {
    assert.deepEqual([...mod.TIMEFRAMES], ['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'], `${name} timeframes`);
    assert.equal(mod.TIMEFRAME_META.W1.binanceInterval, '1w', `${name} W1 interval`);
    assert.equal(mod.TIMEFRAME_META.W1.periodsPerYear, 52, `${name} W1 annualisation`);
  }
});

test('W1-02: Quant Agent admits W1 with the correct Binance interval', () => {
  const agent = read('supabase/functions/nexus-quant-agent/index.ts');
  assert.match(agent, /ALLOWED_TIMEFRAMES = new Set\(\["M5", "M15", "M30", "H1", "H4", "D1", "W1"\]\)/);
  assert.match(agent, /"1w": 604800000/);
  assert.doesNotMatch(agent, /ALLOWED_TIMEFRAMES = new Set\(\["M5", "M15", "M30", "H1", "H4", "D1"\]\)/);
});

test('W1-03: additive migration admits W1 without weakening bridge controls', () => {
  const migration = read('supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql');
  assert.match(migration, /create or replace function public\.nexus_enqueue_due_ict_quant_tasks/);
  assert.match(migration, /'M5','M15','M30','H1','H4','D1','W1'/);
  for (const guard of ['runtime_controls_denied', 'max_concurrency<>1', 'autonomy_stage<>1',
    'daily_budget_usd is distinct from 0', 'grant execute on function public.nexus_enqueue_due_ict_quant_tasks']) {
    assert.ok(migration.includes(guard), `guard must be preserved: ${guard}`);
  }
});

test('W1-04: the real engine evaluates a weekly series and the signal gates accept the interval', async () => {
  const { createDefaultEngine } = await import('../src/quant/quantEngine.ts');
  const { buildQuantSignal } = await import('../supabase/functions/nexus-quant-agent/signal.js');
  const candles = [];
  let price = 60000;
  for (let i = 0; i < 140; i += 1) {
    const close = price * (1 + Math.sin(i / 5) * 0.01);
    const high = Math.max(price, close) * 1.01;
    const low = Math.min(price, close) * 0.99;
    candles.push({ openTime: i * 604800000, open: price, high, low, close, volume: 100 + i });
    price = close;
  }
  const peer = candles.map((c) => ({ ...c, close: c.close / 20, open: c.open / 20, high: c.high / 20, low: c.low / 20 }));
  const ticker = { symbol: 'BTCUSDT', bidPrice: price, bidQty: 2, askPrice: price + 0.01, askQty: 2 };
  const orderBook = { bids: [{ price: price - 0.01, qty: 2 }], asks: [{ price: price + 0.01, qty: 2 }] };
  const now = candles.at(-1).openTime + 604800000;
  const engine = createDefaultEngine();
  const snapshot = engine.evaluateAll({ symbol: 'BTCUSDT', timeframe: 'W1', candles,
    benchmarkCandles: peer, peerCandles: { ETHUSDT: peer }, ticker, orderBook, now });
  assert.equal(snapshot.timeframe, 'W1');
  assert.ok(Number.isFinite(snapshot.compositeAlphaScore));
  assert.ok(Number.isFinite(snapshot.riskFilterStrength));
  const signal = buildQuantSignal({ snapshot, candles, ticker, now, intervalMs: 604800000, tickSize: '0.01' });
  assert.ok(Array.isArray(signal.blockers));
  assert.notEqual(signal.signal_state, undefined);
  assert.equal(signal.safety.live_trading, false);
  assert.equal(signal.safety.orders_created, false);
});
