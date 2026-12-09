'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const stopOf = (orders) => orders.filter((o) => o.role !== 'take_profit');

test('S3: AI quota exhaustion at 2R/3R/5R/10R keeps deterministic protection alive', async () => {
  const fx = await import('./protection-fixtures.mjs');
  for (const r of [2, 3, 5, 10]) {
    const { adapter, engine, policy: pol } = await fx.setup();
    await engine.install(pol);
    const mark = 100 + r * 10;
    const previous = stopOf(await adapter.readOpenOrders(pol.symbol))[0].trigger_price;

    engine.setQuota(false, null);
    const blocked = await engine.proposeAiUpdate(fx.proposal({ stop_price: mark - 5 }));
    assert.equal(blocked.ok, false);
    assert.ok(blocked.reasons.includes('AI_QUOTA_EXHAUSTED'));

    adapter.applyPrice(mark);
    let current = await adapter.readPosition(pol.symbol, 'LONG');
    if (current.quantity < pol.planned_quantity) {
      const resized = await engine.onPartialFill(current);
      assert.equal(resized.ok, true, `r=${r}: ${resized.reasons.join(',')}`);
      current = await adapter.readPosition(pol.symbol, 'LONG');
    }
    const outcome = await engine.onMarketTick(current, mark);
    assert.equal(outcome.ok, true, `r=${r}: ${outcome.reasons.join(',')}`);
    assert.equal(outcome.state, 'FAILSAFE_MANAGEMENT');
    assert.equal(engine.getState().quota_available, false);
    assert.equal(engine.canOpenEntry(), false);
    const stop = stopOf(await adapter.readOpenOrders(pol.symbol))[0];
    assert.ok(stop.trigger_price > previous, `r=${r}: stop must ratchet up`);
    assert.ok(stop.trigger_price < mark, `r=${r}: stop must remain below mark`);
    assert.equal(engine.getState().ai_provider, null);
  }
});

test('S3b: SHORT fallback ratchet moves the stop down only', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup({ policy: { side: 'SHORT' } });
  await engine.install(pol);
  const previous = stopOf(await adapter.readOpenOrders(pol.symbol))[0].trigger_price;
  engine.setQuota(false, null);
  const mark = 100 - 3 * 10;
  adapter.applyPrice(mark);
  let current = await adapter.readPosition(pol.symbol, 'SHORT');
  if (current.quantity < pol.planned_quantity) {
    await engine.onPartialFill(current);
    current = await adapter.readPosition(pol.symbol, 'SHORT');
  }
  const result = await engine.onMarketTick(current, mark);
  assert.equal(result.ok, true, result.reasons.join(','));
  const stop = stopOf(await adapter.readOpenOrders(pol.symbol))[0];
  assert.ok(stop.trigger_price < previous);
  assert.ok(stop.trigger_price > mark);
});

test('S6: worker crash and restart reconciles from durable state without duplicate orders', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, storage, engine, policy: pol, filters } = await fx.setup();
  await engine.install(pol);
  const key = `${pol.symbol}|${pol.side}|${pol.position_mode}`;
  const submitCount = adapter.submitCount();

  const restarted = new lib.ProtectionEngine({
    adapter, store: new lib.DurableStateStore(storage), filters, now: () => fx.NOW_MS,
  });
  restarted.restore(key);
  const watchdog = new lib.Watchdog({ engine: restarted, adapter, policy: null, key,
    now: () => fx.NOW_MS, sleep: async () => {} });
  watchdog.start();
  const result = await watchdog.tickOnce();
  assert.equal(result.ok, true, result.reasons.join(','));
  assert.equal(result.protected, true);
  assert.equal(restarted.getState().state, 'FIXED_PROTECTED');
  assert.equal(adapter.submitCount(), submitCount, 'restart must not resubmit an acknowledged order');
  assert.equal(stopOf(await adapter.readOpenOrders(pol.symbol)).length, 1);
});

test('S7: exchange API outage enters safe mode and reconnect reconciles', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const key = `${pol.symbol}|${pol.side}|${pol.position_mode}`;
  const before = await adapter.readOpenOrders(pol.symbol);
  const submitCount = adapter.submitCount();
  const watchdog = new lib.Watchdog({ engine, adapter, policy: pol, key,
    now: () => fx.NOW_MS, sleep: async () => {} });
  watchdog.start();

  adapter.setOffline(true);
  const down = await watchdog.tickOnce();
  assert.equal(down.ok, false);
  assert.equal(engine.getState().state, 'SAFE_MODE');
  assert.equal(engine.canOpenEntry(), false);
  assert.deepEqual(await (async () => { adapter.setOffline(false); return adapter.readOpenOrders(pol.symbol); })(), before);

  adapter.setOffline(true);
  watchdog.markReconnect();
  const reconnecting = await watchdog.tickOnce();
  assert.equal(reconnecting.ok, false);
  adapter.setOffline(false);
  watchdog.markReconnect();
  const recovered = await watchdog.tickOnce();
  assert.equal(recovered.ok, true, recovered.reasons.join(','));
  assert.equal(engine.getState().state, 'FIXED_PROTECTED');
  assert.equal(adapter.submitCount(), submitCount);
});

test('S7b: circuit breaker, heartbeat, pause and kill switch', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const key = `${pol.symbol}|${pol.side}|${pol.position_mode}`;
  const watchdog = new lib.Watchdog({ engine, adapter, policy: pol, key,
    now: () => fx.NOW_MS, max_failures: 3, sleep: async () => {} });
  watchdog.start();
  adapter.setOffline(true);
  for (let i = 0; i < 3; i += 1) await watchdog.tickOnce();
  assert.equal(watchdog.status().failures, 3);
  assert.equal(watchdog.status().paused, true);
  assert.equal(engine.canOpenEntry(), false);

  watchdog.kill('test kill');
  assert.equal(engine.getState().kill_switch, true);
  assert.equal(engine.canOpenEntry(), false);
  adapter.setOffline(false);
  watchdog.resume();
  const resumed = await watchdog.tickOnce();
  assert.equal(resumed.ok, true, resumed.reasons.join(','));
  assert.equal(engine.getState().kill_switch, false);
  assert.equal(engine.canOpenEntry(), true);
});

test('S13: liquidation-distance guard blocks entry and stop-market slippage is reported', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const unsafe = await fx.setup({ policy: {}, snapshot: { liquidation: 89 } });
  const blocked = await unsafe.engine.install(unsafe.policy);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.includes('LIQUIDATION_BUFFER_UNSAFE'));
  assert.equal(unsafe.adapter.getOpenOrders().length, 0);
  assert.equal(unsafe.engine.canOpenEntry(), false);

  const { adapter, engine, policy: pol } = await fx.setup({ faults: { gap_slippage_bps: 50 } });
  await engine.install(pol);
  const events = adapter.applyPrice(85);
  assert.equal(events.length, 1);
  assert.ok(events[0].fill_price < 90, 'stop-market must be allowed to slip below trigger');
  assert.equal(adapter.getPosition().quantity, 0);

  const cross = await fx.setup({ policy: { margin_mode: 'cross' } });
  const crossResult = await cross.engine.install(cross.policy);
  assert.equal(crossResult.ok, true, crossResult.reasons.join(','));
});

test('S3c: AI recovery requires reconciliation before any new proposal', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  engine.setQuota(false, null);
  engine.setQuota(true, 'groq-free');
  const blocked = await engine.proposeAiUpdate(fx.proposal({ stop_price: 95 }));
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.includes('RECONCILE_REQUIRED_BEFORE_AI_CHANGE'));
  const reconciled = await engine.reconcile();
  assert.equal(reconciled.ok, true, reconciled.reasons.join(','));
  assert.equal(engine.getState().paused, false);
  const allowed = await engine.proposeAiUpdate(fx.proposal({ proposal_id: 'AI-2', stop_price: 95 }));
  assert.equal(allowed.ok, true, allowed.reasons.join(','));
});


test('S16: lost acknowledgement after exchange acceptance stays pending and recovers without duplicate submit', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, storage, engine, policy: pol, filters } = await fx.setup();
  const originalSubmit = adapter.submit.bind(adapter);
  let loseFirstAck = true;
  adapter.submit = async (intent) => {
    const ack = await originalSubmit(intent);
    if (loseFirstAck) {
      loseFirstAck = false;
      throw new Error('SIMULATED_CONNECTION_LOST_AFTER_ACCEPT');
    }
    return ack;
  };

  const first = await engine.install(pol);
  assert.equal(first.ok, false);
  assert.ok(first.reasons.includes('EXCHANGE_READBACK_REQUIRED'));
  const key = `${pol.symbol}|${pol.side}|${pol.position_mode}`;
  const checkpoint = JSON.parse(storage.read(key));
  const uncertainId = Object.keys(checkpoint.idempotency)[0];
  assert.ok(uncertainId, 'failed submit must retain an idempotency key');
  assert.equal(checkpoint.idempotency[uncertainId].status, 'pending');
  const acceptedBeforeRecovery = adapter.getAllOrders().filter((o) => o.client_order_id === uncertainId);
  assert.equal(acceptedBeforeRecovery.length, 1, 'exchange accepted exactly one order');

  adapter.submit = originalSubmit;
  const recovered = new lib.ProtectionEngine({
    adapter, store: new lib.DurableStateStore(storage), filters, now: () => fx.NOW_MS + 120000,
  });
  recovered.restore(key);
  const result = await recovered.install(pol);
  assert.equal(result.ok, true, result.reasons.join(','));
  assert.equal(result.protected, true);
  const acceptedAfterRecovery = adapter.getAllOrders().filter((o) => o.client_order_id === uncertainId);
  assert.equal(acceptedAfterRecovery.length, 1, 'recovery must read exchange state, not resubmit');
});
