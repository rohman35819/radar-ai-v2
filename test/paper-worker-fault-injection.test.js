'use strict';

/**
 * Fault injection for the paper worker crash/fencing boundaries in issue #315.
 * No exchange client, credentials, network call or production state is used.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NOW = 1_780_100_000_000;
const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

async function setup(options = {}) {
  const [{ PaperTaskRunner }, { createPaperDurableStore }] = await Promise.all([
    import('../src/paper/task-runner.mts'),
    import('../src/paper/durable-store.mts'),
  ]);
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-paper-fault-'));
  const store = createPaperDurableStore({
    dir,
    fs: {
      readFile: (p) => realFs.readFile(p, 'utf8'),
      writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
      rename: (p, t) => realFs.rename(p, t),
      mkdir: (p) => realFs.mkdir(p, { recursive: true }),
    },
    now: () => new Date(NOW).toISOString(),
  });
  await store.initialize();
  if (options.killSwitch !== true) {
    await store.setControl({ paused: options.durablePaused === true, kill_switch: false }, 'bos', 'fault injection test');
  }

  const calls = { claim: 0, start: 0, heartbeat: 0, finish: [], audit: 0 };
  const task = {
    task_id: TASK_ID, task_type: 'paper.cycle', autonomy_stage: 'observe',
    fencing_token: options.fencingToken ?? 7, lease_owner: '',
    lease_expires_at_ms: options.expiredLease ? NOW - 1 : NOW + 90_000,
    attempt_count: 1, max_attempts: 3, status: 'claimed',
  };
  const rpc = {
    calls,
    async controls() {
      if (options.controlsDenied) {
        return { worker_enabled: false, paused: true, kill_switch: true,
          autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1 };
      }
      return { worker_enabled: true, paused: options.paused === true,
        kill_switch: options.controlKillSwitch === true,
        autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1 };
    },
    async claim() { calls.claim += 1; return { ...task }; },
    async start(t, w, token) {
      calls.start += 1;
      if (options.startFails) return false;
      return token === t.fencing_token;
    },
    async heartbeat(t, w, token) {
      calls.heartbeat += 1;
      if (options.heartbeatFails) return false;
      return token === t.fencing_token;
    },
    async finish(t, w, token, success, outputRef, error) {
      calls.finish.push({ success, outputRef, error });
      if (options.finishThrowsTimes > 0) {
        options.finishThrowsTimes -= 1;
        throw new Error('NEXUS_RPC_ERROR');
      }
      if (options.finishRejected === true) return false;
      if (options.finishFalseOnce) {
        options.finishFalseOnce = false;
        return false;
      }
      return token === t.fencing_token;
    },
    async hasEffect() { return false; },
    async recordEffect() { return true; },
    async audit() {
      calls.audit += 1;
      if (options.auditThrows) throw new Error('AUDIT_UNAVAILABLE');
    },
  };

  const executorCalls = { count: 0 };
  const position = {
    id: 'paper-position-fault', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
    entryPrice: 100.01, marginUsd: 1, notionalUsd: 3, quantity: 3 / 100.01,
    takeProfitPrice: 110, stopLossPrice: 95, openedAt: NOW, score: 0.9,
    kellyFraction: 0.05, marginMode: 'ISOLATED', leverage: 3,
    referenceEntryPrice: 100, entryFeeUsd: 0.0012, entrySlippageUsd: 0.003,
  };
  const executor = async (request) => {
    executorCalls.count += 1;
    if (options.executorThrows) throw new Error('EXECUTION_CRASH_BEFORE_COMMIT');
    return {
      state: {
        status: 'SIGNAL_CONFIRMED', equityUsd: 100, realisedPnlUsd: 0,
        openPositions: [position], log: [], equityCurve: [], lastEvaluatedAt: NOW,
        paperOnly: true, liveTrading: false,
      },
      fill: {
        fill_id: request.signal.task_id + ':paper-fill', intent_id: request.signal.task_id,
        symbol: 'BTCUSDT', side: 'ENTRY_LONG', quantity: position.quantity,
        reference_price: 100, execution_price: 100.01, fee_usd: 0.0012,
        slippage_usd: 0.003, realized_pnl_usd: 0, margin_usd: 1, leverage: 3,
        notional_usd: 3, position_id: position.id,
        timestamp: new Date(NOW).toISOString(), provenance_ref: request.signal.provenance_ref,
      },
    };
  };

  const originalCommitCycle = store.commitCycle.bind(store);
  store.commitCycle = async (commit) => {
    if (options.failCommit === true) throw new Error('INJECTED_ATOMIC_COMMIT_FAILURE');
    return originalCommitCycle(commit);
  };

  const runner = new PaperTaskRunner({
    rpc, store, executor, now: () => NOW, max_exposure: 0.1, max_age_ms: 90_000,
  });
  const signal = {
    task_id: TASK_ID, symbol: 'BTCUSDT', direction: 'LONG', compositeAlphaScore: 0.9,
    reference_price: 100, as_of: new Date(NOW - 1_000).toISOString(),
    provenance_ref: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', valid: true,
  };
  return { runner, store, rpc, calls, executorCalls, executor, signal, task, options, PaperTaskRunner };
}

test('stale fencing token at start denies before execution and ledger writes', async () => {
  const ctx = await setup({ startFails: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'denied');
  assert.ok(result.reasons.includes('LEASE_FENCING_REJECTED'));
  assert.equal(ctx.executorCalls.count, 0);
  assert.equal(await ctx.store.load(), null);
  assert.equal((await ctx.store.listIntents()).length, 0);
});

test('heartbeat/fencing race denies before execution and writes no effect', async () => {
  const ctx = await setup({ heartbeatFails: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'denied');
  assert.ok(result.reasons.includes('HEARTBEAT_REJECTED'));
  assert.equal(ctx.executorCalls.count, 0);
  assert.equal(await ctx.store.load(), null);
  assert.equal(ctx.calls.finish.at(-1).success, false);
});

test('crash before atomic commit leaves no intent, fill or account state', async () => {
  const ctx = await setup({ executorThrows: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'failure');
  assert.ok(result.reasons.includes('EXECUTION_CRASH_BEFORE_COMMIT'));
  assert.equal(await ctx.store.load(), null);
  assert.equal((await ctx.store.listIntents()).length, 0);
  assert.equal((await ctx.store.listFills()).length, 0);
  assert.equal(ctx.calls.finish.filter((c) => c.success === false).length, 1);
});

test('finish RPC error after commit is finalize_pending, never a failed finalize', async () => {
  const ctx = await setup({ finishThrowsTimes: 1 });
  const first = await ctx.runner.run(ctx.signal);
  assert.equal(first.status, 'finalize_pending');
  assert.equal(first.revision, 1);
  assert.deepEqual(ctx.calls.finish.map((c) => c.success), [true]);
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.load()).revision, 1);

  const replayCtx = await setup({ fencingToken: 8 });
  // Reuse the committed store; a second execution must never happen.
  const replayRunner = new replayCtx.PaperTaskRunner({
    rpc: replayCtx.rpc, store: ctx.store,
    executor: async () => { throw new Error('REPLAY_MUST_NOT_EXECUTE'); },
    now: () => NOW, max_exposure: 0.1, max_age_ms: 90_000,
  });
  const replay = await replayRunner.run(ctx.signal);
  assert.equal(replay.status, 'replayed');
  assert.equal(replay.revision, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.load()).revision, 1);
});

test('fence lost at finish after commit is retryable, not a failure finalize', async () => {
  const ctx = await setup({ finishFalseOnce: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'finalize_pending');
  assert.ok(result.reasons.includes('FINALIZE_FENCE_REJECTED'));
  assert.equal(result.revision, 1);
  assert.deepEqual(ctx.calls.finish.map((c) => c.success), [true]);
  assert.equal((await ctx.store.load()).revision, 1);
});

test('audit outage after commit does not flip a committed cycle to failure', async () => {
  const ctx = await setup({ auditThrows: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'completed');
  assert.equal(result.revision, 1);
  assert.ok(result.reasons.includes('AUDIT_DEGRADED'));
  assert.deepEqual(ctx.calls.finish.map((c) => c.success), [true]);
  assert.equal((await ctx.store.load()).revision, 1);
});

test('runtime and durable pause/kill switch block claim before paper execution', async () => {
  for (const options of [{ paused: true }, { durablePaused: true }, { controlKillSwitch: true }, { killSwitch: true }]) {
    const ctx = await setup(options);
    const result = await ctx.runner.run(ctx.signal);
    assert.equal(result.status, 'denied');
    assert.equal(ctx.calls.claim, 0);
    assert.equal(ctx.executorCalls.count, 0);
    assert.equal(await ctx.store.load(), null);
  }
});

test('injected atomic commit failure leaves no effects and a retry completes', async () => {
  const ctx = await setup({ failCommit: true });
  const failed = await ctx.runner.run(ctx.signal);
  assert.equal(failed.status, 'failure');
  assert.ok(failed.reasons.includes('INJECTED_ATOMIC_COMMIT_FAILURE'));
  assert.equal(await ctx.store.load(), null);
  assert.equal((await ctx.store.listIntents()).length, 0);
  assert.equal((await ctx.store.listFills()).length, 0);
  ctx.options.failCommit = false;
  const recovered = await ctx.runner.run(ctx.signal);
  assert.equal(recovered.status, 'completed');
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.load()).revision, 1);
});

test('committed cycle with rejected finalization replays without state drift', async () => {
  const ctx = await setup({ finishRejected: true });
  const first = await ctx.runner.run(ctx.signal);
  assert.equal(first.status, 'finalize_pending');
  assert.ok(first.reasons.includes('FINALIZE_FENCE_REJECTED'));
  const committed = await ctx.store.getCommittedCycle(TASK_ID + ':paper-cycle');
  assert.ok(committed);
  assert.equal(committed.revision, 1);
  const firstState = await ctx.store.load();
  ctx.options.finishRejected = false;
  const replay = await ctx.runner.run(ctx.signal);
  assert.equal(replay.status, 'replayed');
  assert.equal(ctx.executorCalls.count, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.deepEqual(await ctx.store.load(), firstState);
});

test('concurrent duplicate ticks commit one durable fill and one revision', async () => {
  const ctx = await setup();
  const results = await Promise.all([
    ctx.runner.run(ctx.signal),
    ctx.runner.run(ctx.signal),
  ]);
  assert.ok(results.every((r) => ['completed', 'replayed', 'failure', 'finalize_pending'].includes(r.status)));
  assert.ok(results.some((r) => r.status === 'completed'));
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.getCommittedCycle(TASK_ID + ':paper-cycle')).revision, 1);
  assert.equal((await ctx.store.load()).revision, 1);
  assert.ok(ctx.executorCalls.count <= 2);
});

test('duplicate re-entrant tick with rotated fencing token replays once', async () => {
  const ctx = await setup();
  const first = await ctx.runner.run(ctx.signal);
  assert.equal(first.status, 'completed');
  const secondCtx = await setup({ fencingToken: 8 });
  const secondRunner = new secondCtx.PaperTaskRunner({
    rpc: secondCtx.rpc, store: ctx.store, executor: secondCtx.executor,
    now: () => NOW, max_exposure: 0.1, max_age_ms: 90_000,
  });
  const second = await secondRunner.run(ctx.signal);
  assert.equal(second.status, 'replayed');
  assert.equal(ctx.executorCalls.count, 1);
  assert.equal(secondCtx.executorCalls.count, 0);
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.load()).revision, 1);
});
