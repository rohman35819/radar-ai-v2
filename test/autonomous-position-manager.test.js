'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function fixtures() {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await import('../src/protection/autonomous-position-manager.mts');
  return { ...fx, ...lib };
}

function result(state = 'FIXED_PROTECTED', options = {}) {
  return {
    ok: options.ok ?? true,
    state,
    protected: options.protected ?? state !== 'CLOSED_CONFIRMED',
    protected_quantity: options.protected_quantity ?? 2,
    reasons: options.reasons ?? [],
    acknowledged: [],
    audit: null,
  };
}

function fakeEngine(options = {}) {
  const calls = { boot: 0, install: 0, reconcile: 0, pause: 0, resume: 0, kill: [] };
  let state = options.initialState ?? 'ENTRY_PENDING_PROTECTION';
  const engine = {
    calls,
    boot(policy) {
      calls.boot += 1;
      return { state: options.bootState ?? state, policy };
    },
    getState() { return { state, policy: options.policy ?? null }; },
    async install() {
      calls.install += 1;
      state = options.installState ?? 'FIXED_PROTECTED';
      return result(state, options.installResult ?? {});
    },
    async reconcile() {
      calls.reconcile += 1;
      state = options.reconcileState ?? 'FIXED_PROTECTED';
      return result(state, options.reconcileResult ?? {});
    },
    pause() { calls.pause += 1; },
    resume() { calls.resume += 1; },
    killSwitch(active) { calls.kill.push(active); },
  };
  return engine;
}

function storeWith(value = null) {
  return { load: () => value };
}

test('APM installs protection only for a fresh position with a pre-authorized policy', async () => {
  const { AutonomousPositionManager, policy, snapshot, NOW_MS } = await fixtures();
  const position = snapshot();
  const pol = policy();
  const engine = fakeEngine();
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => [position] },
    store: storeWith(null),
    resolvePolicy: () => pol,
    createEngine: () => engine,
    now: () => NOW_MS,
  });

  const report = await manager.tick();
  assert.equal(report.status, 'ok');
  assert.equal(report.observed_positions, 1);
  assert.equal(report.managed_positions, 1);
  assert.equal(report.protected_positions, 1);
  assert.equal(report.items[0].action, 'installed');
  assert.equal(engine.calls.boot, 1);
  assert.equal(engine.calls.install, 1);
  assert.equal(engine.calls.reconcile, 0);
});

test('APM integrates with the simulated futures adapter and real ProtectionEngine', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, engine, store, policy: pol, snapshot: position } = await fx.setup();
  const manager = new lib.AutonomousPositionManager({
    inventory: adapter,
    store,
    resolvePolicy: () => pol,
    createEngine: () => engine,
    now: () => fx.NOW_MS,
  });

  const report = await manager.tick();
  assert.equal(report.status, 'ok');
  assert.equal(report.items[0].action, 'installed');
  assert.equal(report.items[0].protected, true);
  assert.equal(report.items[0].key, `${position.symbol}|${position.side}|${position.position_mode}`);
  assert.equal(adapter.getOpenOrders().filter((order) => order.role === 'stop_loss').length, 1);
});

test('APM restores persisted positions by reconciling instead of reinstalling', async () => {
  const { AutonomousPositionManager, policy, snapshot, NOW_MS } = await fixtures();
  const position = snapshot();
  const pol = policy();
  const engine = fakeEngine();
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => [position] },
    store: storeWith({ policy: pol, state: 'FIXED_PROTECTED' }),
    resolvePolicy: () => null,
    createEngine: () => engine,
    now: () => NOW_MS,
  });

  const report = await manager.tick();
  assert.equal(report.status, 'ok');
  assert.equal(report.items[0].action, 'reconciled');
  assert.equal(engine.calls.install, 0);
  assert.equal(engine.calls.reconcile, 1);
});

test('APM never places protection on an unknown position without an approved policy', async () => {
  const { AutonomousPositionManager, snapshot, NOW_MS } = await fixtures();
  let created = 0;
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => [snapshot()] },
    store: storeWith(null),
    resolvePolicy: () => null,
    createEngine: () => { created += 1; return fakeEngine(); },
    now: () => NOW_MS,
  });

  const report = await manager.tick();
  assert.equal(report.status, 'degraded');
  assert.equal(report.items[0].action, 'skipped');
  assert.ok(report.items[0].reasons.includes('NO_PREAUTHORIZED_EXIT_POLICY'));
  assert.equal(created, 0);
});

test('APM fails closed on stale snapshots and duplicate position identities', async () => {
  const { AutonomousPositionManager, policy, snapshot, NOW_MS } = await fixtures();
  const pol = policy();
  const stale = snapshot({ observed_at: new Date(NOW_MS - 60_000).toISOString() });
  const duplicate = snapshot({ symbol: 'ETHUSDT' });
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => [stale, duplicate, { ...duplicate }] },
    store: storeWith(null),
    resolvePolicy: () => pol,
    createEngine: () => fakeEngine(),
    now: () => NOW_MS,
  });

  const report = await manager.tick();
  assert.equal(report.status, 'degraded');
  assert.ok(report.items.some((entry) => entry.reasons.includes('STALE_OR_FUTURE_POSITION_SNAPSHOT')));
  assert.ok(report.items.some((entry) => entry.reasons.includes('DUPLICATE_POSITION_IDENTITY')));
});

test('APM reconciles a previously managed position that disappears from a successful inventory', async () => {
  const { AutonomousPositionManager, policy, snapshot, NOW_MS } = await fixtures();
  let inventory = [snapshot()];
  const pol = policy();
  const engine = fakeEngine({ reconcileState: 'CLOSED_CONFIRMED' });
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => inventory },
    store: storeWith(null),
    resolvePolicy: () => pol,
    createEngine: () => engine,
    now: () => NOW_MS,
  });

  const first = await manager.tick();
  assert.equal(first.status, 'ok');
  inventory = [];
  const second = await manager.tick();
  assert.equal(second.status, 'ok');
  assert.equal(second.items[0].action, 'closed');
  assert.equal(second.items[0].state, 'CLOSED_CONFIRMED');
  assert.equal(manager.status().managed, 0);
});

test('APM reports unresolved orphan protection as degraded, not closed', async () => {
  const { AutonomousPositionManager, policy, snapshot, NOW_MS } = await fixtures();
  let inventory = [snapshot()];
  const engine = fakeEngine({
    reconcileState: 'EXIT_PENDING_RECONCILIATION',
    reconcileResult: { ok: true, protected: false },
  });
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => inventory },
    store: storeWith(null),
    resolvePolicy: () => policy(),
    createEngine: () => engine,
    now: () => NOW_MS,
  });

  await manager.tick();
  inventory = [];
  const report = await manager.tick();
  assert.equal(report.status, 'degraded');
  assert.equal(report.items[0].action, 'failed');
  assert.equal(report.items[0].state, 'EXIT_PENDING_RECONCILIATION');
  assert.ok(report.errors.some((entry) => entry.startsWith('MISSING_POSITION_RECONCILIATION_FAILED:')));
});

test('APM serializes ticks and does not interpret inventory failure as a flat position', async () => {
  const { AutonomousPositionManager, policy, snapshot, NOW_MS } = await fixtures();
  let resolveInventory;
  const pending = new Promise((resolve) => { resolveInventory = resolve; });
  const engine = fakeEngine();
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: () => pending },
    store: storeWith(null),
    resolvePolicy: () => policy(),
    createEngine: () => engine,
    now: () => NOW_MS,
  });

  const firstTick = manager.tick();
  const second = await manager.tick();
  assert.equal(second.status, 'busy');
  resolveInventory([snapshot()]);
  const first = await firstTick;
  assert.equal(first.status, 'ok');
  assert.equal(engine.calls.install, 1);
});

test('APM pause and kill switch block all new inventory work', async () => {
  const { AutonomousPositionManager, snapshot, NOW_MS } = await fixtures();
  let reads = 0;
  const engine = fakeEngine();
  const manager = new AutonomousPositionManager({
    inventory: { listOpenPositions: async () => { reads += 1; return [snapshot()]; } },
    store: storeWith(null),
    resolvePolicy: () => null,
    createEngine: () => engine,
    now: () => NOW_MS,
  });

  manager.pause();
  assert.equal((await manager.tick()).status, 'paused');
  manager.setKillSwitch(true);
  assert.equal((await manager.tick()).status, 'killed');
  assert.equal(reads, 0);
  assert.throws(() => manager.resume(), /KILL_SWITCH_ACTIVE/);
  manager.setKillSwitch(false);
  manager.resume();
  assert.equal((await manager.tick()).status, 'degraded');
  assert.equal(reads, 1);
});
