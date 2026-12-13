'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./apm-fixtures.mjs');

async function harness(options = {}) {
  const env = await fx.setup(options.setup ?? {});
  let clock = fx.NOW_MS;
  const rpc = new fx.MemoryWorkerRpc(options.rpc ?? { claimTypes: ['apm.cycle'], controls: { autonomy_stage: 1 } });
  const runner = new fx.ApmTaskRunner({ apm: env.manager, rpc, now: () => clock,
    allowed_task_types: options.allowed ?? ['apm.cycle'], worker_id: 'apm-task-worker' });
  return { ...env, rpc, runner, clock: () => clock, advance: (ms) => { clock += ms; } };
}

function enqueue(rpc, over = {}) {
  rpc.enqueue({ task_id: over.task_id ?? 'task-1', task_type: over.task_type ?? 'apm.cycle',
    autonomy_stage: over.autonomy_stage ?? 'observe', max_attempts: over.max_attempts ?? 3 });
}

test('WP-01: runtime controls deny every task when safety gates are not satisfied', async () => {
  const env = await harness();
  enqueue(env.rpc);
  for (const controls of [{ kill_switch: true }, { paused: true }, { worker_enabled: false },
    { daily_budget_usd: 1 }, { max_concurrency: 2 }, { autonomy_stage: 2 }]) {
    env.rpc.setControls({ kill_switch: false, paused: false, worker_enabled: true,
      daily_budget_usd: 0, max_concurrency: 1, autonomy_stage: 0, ...controls });
    const result = await env.runner.runOne();
    assert.equal(result.status, 'denied', JSON.stringify(controls));
    assert.ok(result.reasons.includes('RUNTIME_CONTROLS_DENIED'));
    assert.equal(env.rpc.getTask('task-1').status, 'queued');
  }
});

test('WP-02: trading task type is denied by default (canonical worker allowlist)', async () => {
  const env = await harness({ rpc: {}, allowed: ['apm.cycle'] });
  enqueue(env.rpc);
  const result = await env.runner.runOne();
  assert.equal(result.status, 'idle', 'canonical Stage 0 only claims healthcheck/observe');
  env.rpc.enqueue({ task_id: 'health-1', task_type: 'system.healthcheck' });
  const denied = await env.runner.runOne();
  assert.equal(denied.status, 'denied');
  assert.ok(denied.reasons[0].startsWith('TASK_TYPE_NOT_ALLOWED'));
});

test('WP-03: one bounded task runs APM cycle with claim/start/heartbeat/finish', async () => {
  const env = await harness();
  enqueue(env.rpc);
  const result = await env.runner.runOne();
  assert.equal(result.status, 'completed', result.reasons.join(';'));
  assert.equal(result.task_id, 'task-1');
  assert.equal(env.manager.status()[0].protected, true);
  assert.equal(env.rpc.getTask('task-1').status, 'succeeded');
  assert.ok(env.rpc.audits.some((a) => a.action === 'task.finish' && a.outcome === 'success'));
});

test('WP-04: replayed task id is idempotent and never creates a second APM cycle', async () => {
  const env = await harness();
  enqueue(env.rpc);
  await env.runner.runOne();
  const orders = env.adapter.getOpenOrders().map((o) => o.order_id);
  env.rpc.enqueue({ task_id: 'task-1', task_type: 'apm.cycle' });
  const replay = await env.runner.runOne();
  assert.equal(replay.status, 'replayed');
  assert.deepEqual(env.adapter.getOpenOrders().map((o) => o.order_id), orders);
  assert.equal(env.rpc.effectsSeen.length, 1);
});

test('WP-05: stale fencing token cannot start, heartbeat or finish a task', async () => {
  const env = await harness();
  enqueue(env.rpc);
  const claimed = await env.rpc.claim('apm-task-worker', 90, fx.NOW_MS);
  assert.ok(claimed);
  assert.equal(await env.rpc.start(claimed, 'apm-task-worker', claimed.fencing_token + 1, 90, fx.NOW_MS), false);
  assert.equal(await env.rpc.start(claimed, 'apm-task-worker', claimed.fencing_token, 90, fx.NOW_MS), true);
  assert.equal(await env.rpc.heartbeat(claimed, 'apm-task-worker', claimed.fencing_token + 1, 90, fx.NOW_MS), false);
  assert.equal(await env.rpc.finish(claimed, 'apm-task-worker', claimed.fencing_token + 1, true, 'forged', null, fx.NOW_MS), false);
  assert.equal(env.rpc.getTask('task-1').status, 'running');
});

test('WP-06: expired lease is recovered by a newer claim and old worker cannot finish', async () => {
  const env = await harness();
  enqueue(env.rpc);
  const old = await env.rpc.claim('apm-task-worker', 30, fx.NOW_MS);
  assert.ok(old);
  env.advance(31000);
  await env.rpc.claim('apm-task-worker', 90, env.clock());
  env.advance(30001);
  const fresh = await env.rpc.claim('apm-replacement', 90, env.clock());
  assert.ok(fresh && fresh.fencing_token > old.fencing_token);
  assert.equal(await env.rpc.finish(old, 'apm-task-worker', old.fencing_token, true, 'late', null, env.clock()), false);
  assert.equal(env.rpc.getTask('task-1').attempt_count, 2);
});

test('WP-07: failed cycles use bounded backoff then dead-letter', async () => {
  const env = await harness();
  enqueue(env.rpc);
  env.manager.killSwitch(true);
  const first = await env.runner.runOne();
  assert.equal(first.status, 'retried', first.reasons.join(';'));
  assert.equal(env.rpc.getTask('task-1').status, 'queued');
  env.advance(15001);
  await env.runner.runOne();
  assert.equal(env.rpc.getTask('task-1').attempt_count, 2);
  env.advance(30001);
  const last = await env.runner.runOne();
  assert.equal(last.status, 'dead_letter', last.reasons.join(';'));
  assert.equal(env.rpc.getTask('task-1').attempt_count, 3);
  assert.equal(env.rpc.getTask('task-1').status, 'dead_letter');
});

test('WP-08: canonical Stage 1 observe task still cannot run APM without explicit arming', async () => {
  const env = await harness({ rpc: { controls: { autonomy_stage: 1 } } });
  enqueue(env.rpc, { task_id: 'stage1', task_type: 'system.healthcheck', autonomy_stage: 'observe' });
  const result = await env.runner.runOne();
  assert.equal(result.status, 'denied');
  assert.ok(result.reasons[0].startsWith('TASK_TYPE_NOT_ALLOWED'));
  assert.equal(env.manager.status().length, 0, 'no APM position was touched');
});

test('WP-09: hydration failure fails the task and records no effect', async () => {
  class BrokenStore extends fx.MemoryLeaseStore {
    async load() { throw new Error('DURABLE_STATE_INVALID'); }
  }
  const env = await harness({ setup: { store: new BrokenStore(() => fx.NOW_MS) } });
  enqueue(env.rpc);
  const result = await env.runner.runOne();
  assert.notEqual(result.status, 'completed', result.reasons.join(';'));
  assert.ok(result.reasons.some((reason) => reason.includes('PERSISTENCE_LOAD_FAILED')),
    JSON.stringify(result.reasons));
  assert.notEqual(env.rpc.getTask('task-1').status, 'succeeded');
  assert.deepEqual(env.rpc.effectsSeen, [], 'a failed hydration must never commit an effect');
});
