'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const stopOf = (orders) => orders.filter((o) => o.role !== 'take_profit');

test('S0: exchange-hosted stop protects the position with engine/AI/worker stopped', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const acknowledged = engine.getState().acknowledged.find((o) => o.role === 'stop_loss');
  assert.ok(acknowledged);
  // No engine, watchdog, NEXUS provider or browser call from here on.
  const events = adapter.applyPrice(85);
  assert.equal(events.length, 1);
  assert.equal(events[0].role, 'stop_loss');
  assert.equal(adapter.getPosition().quantity, 0);
  assert.equal(adapter.getOpenOrders().length, 0);
  assert.equal(acknowledged.order_id, events[0].order_id);
});

test('S1/S9: entry fill is protected only after exchange acknowledgement (LONG and SHORT)', async () => {
  const fx = await import('./protection-fixtures.mjs');
  for (const side of ['LONG', 'SHORT']) {
    const { adapter, engine, policy: pol } = await fx.setup({ policy: { side } });
    const result = await engine.install(pol);
    assert.equal(result.ok, true, `${side}: ${result.reasons.join(',')}`);
    assert.equal(result.state, 'FIXED_PROTECTED');
    assert.equal(result.protected, true);
    assert.equal(engine.canOpenEntry(), true);
    const open = await adapter.readOpenOrders(pol.symbol);
    const stop = stopOf(open);
    assert.equal(stop.length, 1);
    assert.equal(stop[0].quantity, 2);
    assert.equal(stop[0].trigger_price, side === 'LONG' ? 90 : 110);
    assert.equal(stop[0].reduce_only, true);
    assert.equal(open.filter((o) => o.role === 'take_profit').length, 1);
    assert.ok(engine.getState().audit.some((a) => a.action === 'install_initial_stop' && a.decision === 'accepted'));
  }
});

test('S2: partial fill resizes exchange stop to the actually filled quantity', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  adapter.setFilledQuantity(1.2);
  const current = await adapter.readPosition(pol.symbol, 'LONG');
  const result = await engine.onPartialFill(current);
  assert.equal(result.ok, true, result.reasons.join(','));
  const stops = stopOf(await adapter.readOpenOrders(pol.symbol));
  assert.equal(stops.length, 1, 'old stop must be cancelled after replacement is acknowledged');
  assert.equal(stops[0].quantity, 1.2);
  assert.equal(engine.getState().protected_for_quantity, 1.2);
  assert.equal(engine.canOpenEntry(), true);
});

test('S4: runner survives the initial 3R TP and keeps a separate runner stop', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  adapter.applyPrice(120);
  const arm = await engine.proposeAiUpdate(fx.proposal({ target_state: 'RUNNER_ARMING', stop_price: 110 }));
  assert.equal(arm.ok, true, arm.reasons.join(','));
  assert.equal(arm.state, 'RUNNER_ARMING');
  const tpEvents = adapter.applyPrice(130);
  assert.equal(tpEvents.length, 1);
  assert.equal(adapter.getPosition().quantity, 1, 'partial TP closes only the ladder fraction');
  const active = await engine.proposeAiUpdate(fx.proposal({ proposal_id: 'AI-2',
    target_state: 'RUNNER_ACTIVE', stop_price: 120 }));
  assert.equal(active.ok, true, active.reasons.join(','));
  assert.equal(active.state, 'RUNNER_ACTIVE');
  adapter.applyPrice(150);
  assert.equal(adapter.getPosition().quantity, 1, 'runner must not be closed by the stale 3R TP');
  assert.ok(stopOf(await adapter.readOpenOrders(pol.symbol)).some((o) => o.trigger_price === 120));
});

test('S5: rejected or timed-out stop amendment keeps the previously acknowledged stop', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const before = stopOf(await adapter.readOpenOrders(pol.symbol))[0];

  adapter.setFaults({ ack_timeout: true });
  const timeout = await engine.proposeAiUpdate(fx.proposal({ stop_price: 95 }));
  assert.equal(timeout.ok, false);
  assert.ok(timeout.reasons.includes('ACK_TIMEOUT'));
  assert.deepEqual(stopOf(await adapter.readOpenOrders(pol.symbol)), [before]);

  adapter.setFaults({ reject_roles: ['stop_loss'], reject_reason: 'EXCHANGE_REJECTED' });
  const rejected = await engine.proposeAiUpdate(fx.proposal({ proposal_id: 'AI-2', stop_price: 96 }));
  assert.equal(rejected.ok, false);
  assert.ok(rejected.reasons.includes('EXCHANGE_REJECTED'));
  assert.deepEqual(stopOf(await adapter.readOpenOrders(pol.symbol)), [before]);
  assert.equal(engine.getState().state, 'FIXED_PROTECTED');
  assert.equal(engine.canOpenEntry(), true);
});

test('S5b: AI can never widen initial risk or lower a LONG stop', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const wider = await engine.proposeAiUpdate(fx.proposal({ stop_price: 85 }));
  assert.equal(wider.ok, false);
  assert.ok(wider.reasons.includes('LONG_STOP_MUST_NOT_FALL') || wider.reasons.includes('INITIAL_RISK_WIDENED'));

  const { engine: shortEngine, policy: shortPolicy } = await fx.setup({ policy: { side: 'SHORT' } });
  await shortEngine.install(shortPolicy);
  const shortWider = await shortEngine.proposeAiUpdate(fx.proposal({ stop_price: 115 }));
  assert.equal(shortWider.ok, false);
  assert.ok(shortWider.reasons.includes('SHORT_STOP_MUST_NOT_RISE') || shortWider.reasons.includes('INITIAL_RISK_WIDENED'));
});

test('S8: duplicate acks and repeated events never create duplicate protective orders', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup({ faults: { duplicate_acks: true } });
  await engine.install(pol);
  const count = adapter.submitCount();
  const openBefore = await adapter.readOpenOrders(pol.symbol);
  const repeat = await engine.install(pol);
  assert.equal(repeat.ok, true);
  assert.equal(adapter.submitCount(), count);
  assert.deepEqual(await adapter.readOpenOrders(pol.symbol), openBefore);

  const intent = engine.getState().desired[0];
  const ack1 = await adapter.submit(intent);
  const ack2 = await adapter.submit(intent);
  assert.equal(ack1.order_id, ack2.order_id);
  assert.equal(stopOf(await adapter.readOpenOrders(pol.symbol)).length, 1);
  assert.ok(adapter.duplicateEventCount() >= 2);
});

test('S10: one-way and hedge mode use the correct positionSide semantics', async () => {
  const fx = await import('./protection-fixtures.mjs');
  for (const position_mode of ['one-way', 'hedge']) {
    const { engine, policy: pol } = await fx.setup({ policy: { position_mode } });
    const result = await engine.install(pol);
    assert.equal(result.ok, true, result.reasons.join(','));
    const stop = engine.getState().desired.find((i) => i.role === 'stop_loss');
    assert.equal(stop.position_side, position_mode === 'hedge' ? pol.side : null);
    assert.equal(stop.order_side, pol.side === 'LONG' ? 'SELL' : 'BUY');
    assert.equal(stop.reduce_only, true);
  }
});

test('S12: TP/SL race and partial exit never close more than the remaining position', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const tpEvents = adapter.applyPrice(130);
  assert.equal(tpEvents.reduce((sum, e) => sum + e.quantity, 0), 1);
  const stopEvents = adapter.applyPrice(85);
  assert.equal(stopEvents.reduce((sum, e) => sum + e.quantity, 0), 1);
  assert.equal(adapter.getPosition().quantity, 0);
  assert.equal(tpEvents[0].fill_price, 130);
  assert.ok(stopEvents[0].fill_price <= 90);
});
