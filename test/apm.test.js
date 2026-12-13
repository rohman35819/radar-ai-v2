'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./apm-fixtures.mjs');

async function boot(options = {}) {
  const env = await fx.setup(options);
  const discovery = await env.manager.discover();
  const adopted = await env.manager.adopt();
  return { ...env, discovery, adopted };
}

test('APM-01: LONG and SHORT positions are adopted with direction-correct protection', async () => {
  for (const side of ['LONG', 'SHORT']) {
    const env = await boot({ snapshot: { side } });
    assert.equal(env.discovery.positions[0].origin, 'planned');
    assert.equal(env.adopted.length, 1);
    const status = env.manager.status()[0];
    assert.equal(status.protected, true, side);
    const stop = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss');
    assert.ok(stop, side);
    assert.equal(stop.reduce_only, true);
    assert.equal(stop.position_side, null, 'one-way must not send positionSide');
  }
});

test('APM-02: newly opened planned position receives stop + TP1/TP2/TP3 + runner policy', async () => {
  const env = await boot();
  const orders = env.adapter.getOpenOrders();
  assert.equal(orders.filter((o) => o.role === 'stop_loss').length, 1);
  assert.equal(orders.filter((o) => o.role === 'take_profit').length, 3);
  const status = env.manager.status()[0];
  assert.equal(status.protected_quantity, 2);
  assert.equal(status.actual_quantity, 2);
});

test('APM-03: manually opened exchange position is detected but never auto-managed', async () => {
  const env = await fx.setup({ plans: [] });
  const discovery = await env.manager.discover();
  assert.equal(discovery.positions[0].origin, 'manual');
  assert.ok(discovery.issues.some((i) => i.code === 'MANUAL_POSITION_REQUIRES_REVIEW'));
  assert.equal((await env.manager.adopt()).length, 0);
  assert.equal(env.manager.status().length, 0);
  assert.equal(env.adapter.getAllOrders().length, 0);
});

test('APM-04: partial fill resizes stop to actual remaining quantity without duplicates', async () => {
  const env = await boot();
  const before = env.adapter.submitCount();
  env.adapter.setFilledQuantity(1.2);
  const report = await env.manager.runOnce();
  const status = env.manager.status()[0];
  assert.ok(Math.abs(status.protected_quantity - 1.2) < 0.11, JSON.stringify(status));
  assert.equal(status.actual_quantity, 1.2);
  assert.ok(env.adapter.submitCount() > before, 'resize must be submitted');
  assert.equal(report.reasons.includes('UNKNOWN_ORDER_BLOCKS_RISK_ACTIONS'), false);
});

test('APM-05: TP1/TP2/TP3 fill sequentially and AI runner extension is validated', async () => {
  const env = await boot();
  const events = [];
  for (const price of [130, 140, 150]) {
    events.push(...env.adapter.applyPrice(price));
    await env.manager.cycle();
  }
  assert.equal(events.filter((e) => e.role === 'take_profit').length, 3);
  assert.ok(Math.abs(env.adapter.getPosition().quantity - 0.5) < 1e-6);
  const arming = await env.manager.submitAiProposalDetailed(fx.proposal({ target_state: 'RUNNER_ARMING', stop_price: 105 }));
  assert.equal(arming.ok, true, arming.reasons.join(';'));
  const accepted = await env.manager.submitAiProposalDetailed(fx.proposal({ proposal_id: 'AI-2', target_state: 'RUNNER_ACTIVE', stop_price: 120 }));
  assert.equal(accepted.ok, true, accepted.reasons.join(';'));
  assert.ok(env.adapter.getOpenOrders().some((o) => o.role === 'runner_stop'));
});

test('APM-06: deterministic fallback ratchet moves LONG stop up and SHORT stop down', async () => {
  for (const [side, price, up] of [['LONG', 120, true], ['SHORT', 80, false]]) {
    const env = await boot({ snapshot: { side } });
    const before = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss').trigger_price;
    env.manager.setQuota(false, null);
    env.adapter.applyPrice(price);
    await env.manager.cycle();
    const after = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss').trigger_price;
    if (up) assert.ok(after > before, `${side}: ${before} -> ${after}`);
    else assert.ok(after < before, `${side}: ${before} -> ${after}`);
  }
});

test('APM-07: AI quota exhaustion rejects proposals but deterministic protection keeps running', async () => {
  const env = await boot();
  env.manager.setQuota(false, null);
  assert.equal(await env.manager.submitAiProposal(fx.proposal()), false);
  env.adapter.applyPrice(120);
  const report = await env.manager.cycle();
  assert.equal(report.reasons.includes('AI_PROPOSAL_REJECTED'), false);
  const stop = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss');
  assert.ok(stop.trigger_price > 90);
});

test('APM-08: AI provider outage fails closed without degrading protection', async () => {
  const env = await boot();
  const before = env.adapter.getOpenOrders().length;
  const manager = env.manager.constructor;
  const withProvider = new manager({ adapter: env.adapter, plans: [env.plan], symbols: ['BTCUSDT'],
    store: env.store, now: () => fx.NOW_MS, worker_id: 'apm-test',
    aiProvider: async () => { throw new Error('PROVIDER_OFFLINE'); }, ai_every_n_cycles: 1 });
  await withProvider.discover();
  await withProvider.adopt();
  const report = await withProvider.runOnce();
  assert.ok(report.reasons.some((r) => r.startsWith('AI_PROVIDER_UNAVAILABLE')));
  assert.ok(env.adapter.getOpenOrders().length >= before);
  assert.equal(withProvider.status()[0].protected, true);
});

test('APM-09: worker restart restores durable state without resubmitting protection', async () => {
  const first = await boot();
  const submitted = first.adapter.submitCount();
  const restarted = fx.createApm({ adapter: first.adapter, plans: [first.plan], symbols: ['BTCUSDT'],
    store: first.store, now: () => fx.NOW_MS, worker_id: 'apm-restart' });
  await restarted.discover();
  await restarted.adopt();
  const report = await restarted.cycle();
  assert.equal(restarted.status()[0].protected, true);
  assert.equal(first.adapter.submitCount(), submitted, 'restart must not create duplicate orders');
  assert.equal(report.reasons.includes('UNKNOWN_ORDER_BLOCKS_RISK_ACTIONS'), false);
});

test('APM-10: reconnect forces reconciliation and creates no new order', async () => {
  const env = await boot();
  const submitted = env.adapter.submitCount();
  env.manager.markReconnect();
  await env.manager.cycle();
  assert.equal(env.adapter.submitCount(), submitted);
  assert.equal(env.manager.status()[0].protected, true);
});

test('APM-11: duplicate protective order is detected and cancelled once; duplicate task is ignored', async () => {
  const env = await boot();
  const duplicate = env.reduceIntent({ client_order_id: 'DUP-1', policy_id: 'APM-1', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'one-way', role: 'stop_loss', quantity: 2, trigger_price: 90,
    close_position: false, generation: 99, at: fx.iso(), reason: 'injected duplicate' });
  await env.adapter.submit(duplicate);
  const openBefore = env.adapter.getOpenOrders().length;
  const report = await env.manager.cycle();
  assert.ok(report.reasons.some((r) => r.startsWith('DUPLICATE_ORDERS')));
  await env.manager.cycle();
  assert.equal(env.adapter.getOpenOrders().length, openBefore - 1, 'duplicate task must not resubmit');
  const dup = env.adapter.getAllOrders().find((o) => o.client_order_id === 'DUP-1');
  assert.equal(dup.status, 'CANCELED');
});

test('APM-12: exchange timeout blocks initial protection and never amends an acknowledged stop', async () => {
  const timeout = await boot({ faults: { ack_timeout: true } });
  assert.equal(timeout.adapter.getOpenOrders().length, 0);
  assert.equal(timeout.manager.status()[0].protected, false);
  timeout.adapter.setFaults({});
  const healthy = await boot();
  const before = healthy.adapter.getOpenOrders().find((o) => o.role === 'stop_loss').trigger_price;
  healthy.adapter.setFaults({ ack_timeout: true });
  const result = await healthy.manager.submitAiProposalDetailed(fx.proposal({ target_state: 'RUNNER_ARMING', stop_price: 105 }));
  assert.equal(result.ok, false);
  assert.equal(healthy.adapter.getOpenOrders().find((o) => o.role === 'stop_loss').trigger_price, before);
});

test('APM-13: rejected amend keeps the old acknowledged stop and does not advance state', async () => {
  const env = await boot();
  const before = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss');
  env.adapter.setFaults({ reject_roles: ['stop_loss'] });
  const result = await env.manager.submitAiProposalDetailed(fx.proposal({ target_state: 'RUNNER_ARMING', stop_price: 105 }));
  assert.equal(result.ok, false);
  const after = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss');
  assert.equal(after.order_id, before.order_id);
  assert.equal(after.trigger_price, before.trigger_price);
});

test('APM-14: stale exchange snapshot enters safe mode without touching orders', async () => {
  const env = await boot();
  const orders = env.adapter.getAllOrders().length;
  env.adapter.setFaults({ stale_data: true });
  const report = await env.manager.cycle();
  assert.ok(report.reasons.some((r) => r.includes('STALE_POSITION_SNAPSHOT')));
  assert.equal(env.manager.status()[0].health, 'degraded');
  assert.equal(env.adapter.getAllOrders().length, orders);
});

test('APM-15: changed position quantity is reconciled with exchange before any new risk action', async () => {
  const env = await boot();
  env.adapter.setFilledQuantity(0.6);
  await env.manager.runOnce();
  const status = env.manager.status()[0];
  assert.ok(Math.abs(status.protected_quantity - 0.6) < 0.11);
  const stop = env.adapter.getOpenOrders().find((o) => o.role === 'stop_loss');
  assert.ok(Math.abs(stop.quantity - 0.6) < 0.11);
});

test('APM-16: kill switch halts every position and blocks AI proposals', async () => {
  const env = await boot();
  const orders = env.adapter.getAllOrders().length;
  env.manager.killSwitch(true);
  const report = await env.manager.cycle();
  assert.ok(report.reasons.includes('MANAGER_HALTED'));
  assert.equal(await env.manager.submitAiProposal(fx.proposal()), false);
  assert.equal(env.adapter.getAllOrders().length, orders);
  env.manager.resume();
  assert.equal((await env.manager.cycle()).ok, true);
});

test('APM-17: repeated exchange failure opens the circuit without placing orders', async () => {
  const env = await boot();
  const submitted = env.adapter.submitCount();
  env.adapter.setOffline(true);
  for (let i = 0; i < 3; i += 1) await env.manager.cycle();
  assert.equal(env.manager.status()[0].health, 'degraded');
  assert.ok(env.manager.status()[0].reasons.some((r) => r.startsWith('EXCHANGE_UNAVAILABLE')));
  assert.equal(env.adapter.submitCount(), submitted);
});

test('APM-18: unavailable database dead-letters the tick and halts instead of retrying stale state', async () => {
  class BrokenStore extends fx.MemoryLeaseStore {
    async flush() { throw new Error('DATABASE_UNAVAILABLE'); }
  }
  const store = new BrokenStore(() => fx.NOW_MS);
  const env = await boot({ store });
  const report = await env.manager.cycle();
  assert.ok(report.reasons.some((r) => r.startsWith('FLUSH_FAILED')));
  assert.ok(store.deadLetters.some((d) => d.code === 'FLUSH_FAILED'));
  assert.ok(env.manager.status()[0].reasons.some((r) => r.startsWith('FLUSH_FAILED')));
});

test('APM-19: exchange outage keeps existing protection and reports the exact blocker', async () => {
  const env = await boot();
  const before = env.adapter.getOpenOrders().map((o) => o.order_id);
  env.adapter.setOffline(true);
  const report = await env.manager.cycle();
  assert.ok(report.reasons.some((r) => r.startsWith('EXCHANGE_UNAVAILABLE')));
  assert.deepEqual(env.adapter.getOpenOrders().map((o) => o.order_id), before);
});

test('APM-20: restart recovery reconciles unknown orders and never duplicates protection', async () => {
  const first = await boot();
  const stray = first.reduceIntent({ client_order_id: 'STRAY-1', policy_id: 'APM-1', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'one-way', role: 'stop_loss', quantity: 2, trigger_price: 89,
    close_position: false, generation: 99, at: fx.iso(), reason: 'manual exchange order' });
  await first.adapter.submit(stray);
  const submitted = first.adapter.submitCount();
  const restarted = fx.createApm({ adapter: first.adapter, plans: [first.plan], symbols: ['BTCUSDT'],
    store: first.store, now: () => fx.NOW_MS, worker_id: 'apm-test' });
  await restarted.discover();
  await restarted.adopt();
  const report = await restarted.cycle();
  assert.ok(report.reasons.some((r) => r.includes('UNKNOWN_ORDER_BLOCKS_RISK_ACTIONS')));
  assert.equal(first.adapter.submitCount(), submitted);
  assert.equal(restarted.status()[0].protected, true);
});

test('APM-21: authoritative position checkpoint is loaded before adoption', async () => {
  class TrackingStore extends fx.MemoryLeaseStore {
    loadCalls = 0;
    async load(key) { this.loadCalls += 1; return super.load(key); }
  }
  const store = new TrackingStore(() => fx.NOW_MS);
  const env = await boot({ store });
  assert.equal(store.loadCalls, 1, 'load must precede engine boot/install');
  assert.equal(env.adopted.length, 1);
  assert.equal(env.manager.status()[0].protected, true);
});

test('APM-22: every early-return position cycle flushes durable state', async () => {
  class TrackingStore extends fx.MemoryLeaseStore {
    flushCalls = 0;
    async flush() { this.flushCalls += 1; return super.flush(); }
  }
  const store = new TrackingStore(() => fx.NOW_MS);
  const env = await boot({ store });
  const before = store.flushCalls;
  env.adapter.setOffline(true);
  const report = await env.manager.cycle();
  assert.ok(report.reasons.some((reason) => reason.startsWith('EXCHANGE_UNAVAILABLE')));
  assert.equal(store.flushCalls, before + 1, 'exchange outage path must still flush');
});

test('APM-23: persistence load failure blocks adoption and all order mutations', async () => {
  class CorruptStore extends fx.MemoryLeaseStore {
    async load() { throw new Error('DURABLE_STATE_INVALID'); }
  }
  const store = new CorruptStore(() => fx.NOW_MS);
  const env = await fx.setup({ store });
  await env.manager.discover();
  assert.equal((await env.manager.adopt()).length, 0);
  assert.ok(env.manager.status().length === 0);
  assert.ok(env.manager['discovery'].issues.some((issue) => issue.code === 'PERSISTENCE_LOAD_FAILED'));
  assert.equal(env.adapter.submitCount(), 0);
});

test('APM-24: SQL store rejects present-but-corrupt checkpoints instead of treating them as new', async () => {
  const { SqlProtectionStore } = await import('../src/protection/sql-protection-store.mts');
  const store = new SqlProtectionStore({
    async query() { return [{ checkpoint: { state: { schema_version: 999 }, revision: 4 } }]; },
  });
  await assert.rejects(store.load('BTCUSDT|LONG|one-way'), /DURABLE_STATE_INVALID/);
});

test('APM-25: SQL store treats an absent checkpoint as a genuinely new position', async () => {
  const { SqlProtectionStore } = await import('../src/protection/sql-protection-store.mts');
  const store = new SqlProtectionStore({
    async query() { return [{ checkpoint: null }]; },
  });
  assert.equal(await store.load('BTCUSDT|LONG|one-way'), null);
});

/** In-process model of the additive SQL checkpoint/lease RPCs; no network or credentials. */
function sqlExecutor() {
  const rows = new Map();
  const intents = new Map();
  return {
    rows,
    async query(text, params) {
      if (text.includes('load_checkpoint')) {
        const row = rows.get(params[0]);
        return [{ checkpoint: row ? { state: row.json, revision: row.revision } : null }];
      }
      if (text.includes('initialize_state')) {
        const [key, json] = params;
        if (rows.has(key)) return [{ ok: false }];
        rows.set(key, { json: String(json), revision: 0, owner: null, expires: 0, token: 0 });
        return [{ ok: true }];
      }
      if (text.includes('save_state')) {
        const [key, json, expected] = params;
        const row = rows.get(key);
        if (!row || row.revision !== Number(expected)) return [{ revision: null }];
        row.json = String(json);
        row.revision += 1;
        return [{ revision: row.revision }];
      }
      if (text.includes('claim_position')) {
        const [key, worker, seconds] = params;
        const row = rows.get(key);
        if (!row) return [{ fencing_token: null }];
        if (row.owner && row.expires > fx.NOW_MS && row.owner !== worker) return [{ fencing_token: null }];
        row.owner = worker;
        row.expires = fx.NOW_MS + Number(seconds) * 1000;
        row.token += 1;
        return [{ fencing_token: row.token }];
      }
      if (text.includes('heartbeat_position')) {
        const [key, worker, token, seconds] = params;
        const row = rows.get(key);
        if (!row || row.owner !== worker || row.token !== Number(token) || row.expires <= fx.NOW_MS) {
          return [{ ok: false }];
        }
        row.expires = fx.NOW_MS + Number(seconds) * 1000;
        return [{ ok: true }];
      }
      if (text.includes('release_position')) {
        const [key, worker, token] = params;
        const row = rows.get(key);
        if (!row || row.owner !== worker || row.token !== Number(token)) return [{ ok: false }];
        row.owner = null;
        row.expires = 0;
        return [{ ok: true }];
      }
      if (text.includes('mark_idempotency')) {
        const id = params[1];
        if (intents.has(id)) return [{ ok: false }];
        intents.set(id, true);
        return [{ ok: true }];
      }
      if (text.includes('append_audit') || text.includes('dead_letter')) return [{ ok: true }];
      throw new Error(`UNSUPPORTED_RPC: ${text}`);
    },
  };
}

test('APM-26: SQL-capable store bootstraps a new checkpoint before claiming its lease', async () => {
  class InitializingStore extends fx.MemoryLeaseStore {
    initialized = new Set();
    async initialize(key, record) {
      this.write(key, JSON.stringify(record));
      this.initialized.add(key);
      return true;
    }
    async claim(key, worker, leaseSeconds, nowMs) {
      if (!this.initialized.has(key)) return null;
      return super.claim(key, worker, leaseSeconds, nowMs);
    }
  }
  const store = new InitializingStore(() => fx.NOW_MS);
  const env = await boot({ store });
  assert.equal(env.adopted.length, 1);
  assert.equal(env.manager.status()[0].leased, true);
  assert.equal(env.manager.status()[0].protected, true);
});

test('APM-27: SQL checkpoint initialize failure keeps its persistence reason code', async () => {
  class FailingInitStore extends fx.MemoryLeaseStore {
    async initialize() { throw new Error('DURABLE_STATE_INVALID'); }
  }
  const store = new FailingInitStore(() => fx.NOW_MS);
  const env = await fx.setup({ store });
  await env.manager.discover();
  assert.equal((await env.manager.adopt()).length, 0);
  assert.ok(env.manager['discovery'].issues.some((issue) => issue.code === 'PERSISTENCE_INITIALIZE_FAILED'),
    JSON.stringify(env.manager['discovery'].issues));
  assert.equal(env.adapter.submitCount(), 0, 'failed persistence must not mutate exchange orders');
});

test('APM-28: SQL-backed restart restores the checkpoint and rejects a stale fencing token', async () => {
  const { SqlProtectionStore } = await import('../src/protection/sql-protection-store.mts');
  const executor = sqlExecutor();
  const key = 'BTCUSDT|LONG|one-way';
  const first = await boot({ store: new SqlProtectionStore(executor), worker_id: 'apm-restart' });
  assert.equal(first.adopted.length, 1);
  assert.equal(first.manager.status()[0].protected, true);
  const before = await new SqlProtectionStore(executor).load(key);
  assert.ok(before && before.position_key === key);

  const restarted = await boot({ store: new SqlProtectionStore(executor), worker_id: 'apm-restart' });
  assert.equal(restarted.adopted.length, 1);
  const restored = restarted.manager.status()[0];
  assert.equal(restored.protected, true);
  assert.equal(restored.protected_quantity, before.protected_for_quantity);
  assert.equal(executor.rows.size, 1, 'restart must not create a second checkpoint');
  assert.equal(await new SqlProtectionStore(executor).claim(key, 'stale-worker', 60, fx.NOW_MS), null,
    'a different worker must not inherit the live fencing token');
});

test('APM-29: flush and dead-letter failures stay fail-closed and are reported', async () => {
  class FailingStore extends fx.MemoryLeaseStore {
    async flush() { throw new Error('DB_UNAVAILABLE'); }
    async deadLetter() { throw new Error('DEAD_LETTER_UNAVAILABLE'); }
  }
  const store = new FailingStore(() => fx.NOW_MS);
  const env = await fx.setup({ store });
  await env.manager.discover();
  await env.manager.adopt();
  const report = await env.manager.cycle();
  assert.ok(report.reasons.some((reason) => reason.startsWith('FLUSH_FAILED')),
    JSON.stringify(report.reasons));
  assert.ok(report.reasons.includes('DEAD_LETTER_FAILED'), JSON.stringify(report.reasons));
  assert.equal(env.manager.status()[0].health, 'halted', 'storage failure must not look safely managed');
  await env.manager.stop();
  assert.equal(env.manager.status()[0].health, 'halted');
});

test('APM-30: stop flushes fenced writes before releasing the lease', async () => {
  const calls = [];
  class OrderedStore extends fx.MemoryLeaseStore {
    async flush() { calls.push('flush'); return super.flush(); }
    async release(...args) { calls.push('release'); return super.release(...args); }
  }
  const store = new OrderedStore(() => fx.NOW_MS);
  const env = await fx.setup({ store });
  await env.manager.discover();
  await env.manager.adopt();
  await env.manager.cycle();
  calls.length = 0;

  await env.manager.stop();

  assert.equal(calls[0], 'flush', 'pending state must be persisted while the lease is still fenced');
  assert.ok(calls.includes('release'), 'the lease must still be released on a clean stop');
  assert.equal(env.manager.status()[0].leased, false);
});
