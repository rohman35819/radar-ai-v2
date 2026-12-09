'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NOW = 1_760_000_000_000;
const TASK_ID = '11111111-1111-4111-8111-111111111111';

async function setup(options = {}) {
  const [{ PaperTaskRunner }, { createPaperDurableStore }] = await Promise.all([
    import('../src/paper/task-runner.mts'),
    import('../src/paper/durable-store.mts'),
  ]);
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-paper-runner-'));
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
  if (options.killSwitch !== true) await store.setControl({ paused: options.durablePaused === true, kill_switch: false }, 'bos', 'paper cycle test');

  const calls = { claim: 0, start: 0, heartbeat: 0, finish: [], audit: [], effects: [] };
  let executorCalls = 0;
  const task = {
    task_id: TASK_ID, task_type: options.taskType || 'paper.cycle',
    autonomy_stage: 'observe', fencing_token: 7, lease_owner: '',
    lease_expires_at_ms: options.leaseExpired ? NOW : NOW + 90_000,
    attempt_count: 1, max_attempts: 3, status: 'claimed',
  };
  const rpc = {
    calls,
    async controls() {
      return {
        worker_enabled: true, paused: options.paused === true, kill_switch: options.controlKillSwitch === true,
        autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1,
      };
    },
    async claim() { calls.claim += 1; return options.noTask ? null : { ...task }; },
    async start(t, w, token) { calls.start += 1; return options.startRejected !== true && token === t.fencing_token; },
    async heartbeat(t, w, token) { calls.heartbeat += 1; return options.heartbeatRejected !== true && token === t.fencing_token; },
    async finish(t, w, token, success, outputRef, error) {
      calls.finish.push({ success, outputRef, error });
      if (options.finishThrows === true) throw new Error('INJECTED_FINISH_RPC_FAILURE');
      return options.finishRejected !== true && token === t.fencing_token;
    },
    async hasEffect() { return false; },
    async recordEffect() { return true; },
    async audit(event) { if (options.auditRejected === true) throw new Error('INJECTED_AUDIT_FAILURE'); calls.audit.push(event); },
  };
  const executor = async (request) => {
    executorCalls += 1;
    const position = {
      id: 'paper-position-1', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
      entryPrice: 100.01, marginUsd: 1, notionalUsd: 3, quantity: 3 / 100.01,
      takeProfitPrice: 110, stopLossPrice: 95, openedAt: NOW, score: 0.9,
      kellyFraction: 0.05, marginMode: 'ISOLATED', leverage: 3,
      referenceEntryPrice: 100, entryFeeUsd: 0.0012, entrySlippageUsd: 0.003,
    };
    return {
      state: {
        status: 'SIGNAL_CONFIRMED', equityUsd: 100, realisedPnlUsd: 0,
        openPositions: [position], log: [], equityCurve: [], lastEvaluatedAt: NOW,
        paperOnly: true, liveTrading: false,
      },
      fill: {
        fill_id: request.signal.task_id + ':paper-fill', intent_id: request.signal.task_id, symbol: 'BTCUSDT',
        side: 'ENTRY_LONG', quantity: position.quantity, reference_price: 100,
        execution_price: 100.01, fee_usd: 0.0012, slippage_usd: 0.003,
        realized_pnl_usd: 0, margin_usd: 1, leverage: 3, notional_usd: 3,
        position_id: position.id, timestamp: new Date(NOW).toISOString(),
        provenance_ref: request.signal.provenance_ref,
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
    task_id: TASK_ID, symbol: 'BTCUSDT', direction: 'LONG',
    compositeAlphaScore: 0.9, reference_price: 100,
    as_of: new Date(options.stale ? NOW - 200_000 : NOW - 1_000).toISOString(),
    provenance_ref: 'https://github.com/rohman35819/radar-ai-v2/issues/287',
    valid: options.invalidSignal ? false : true,
  };
  return { runner, store, rpc, calls, executor, getExecutorCalls: () => executorCalls, signal, PaperTaskRunner, options };
}

test('paper cycle runs through admission, lease, risk gate and durable ledger', async () => {
  const ctx = await setup();
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'completed');
  assert.equal(result.task_id, TASK_ID);
  assert.equal(result.revision, 1);
  assert.equal(ctx.getExecutorCalls(), 1);
  assert.equal(ctx.calls.claim, 1);
  assert.equal(ctx.calls.start, 1);
  assert.equal(ctx.calls.heartbeat, 1);
  assert.equal(ctx.calls.finish[0].success, true);
  assert.equal((await ctx.store.load()).revision, 1);
  const intents = await ctx.store.listIntents();
  assert.equal(intents.length, 1);
  assert.equal(intents[0].status, 'recorded');
  assert.equal(intents[0].idempotency_key, `${TASK_ID}:paper-cycle`);
  assert.ok(ctx.calls.audit.some((event) => event.action === 'paper.cycle_completed'));
});

test('replayed task is not executed twice and reports replayed', async () => {
  const ctx = await setup();
  assert.equal((await ctx.runner.run(ctx.signal)).status, 'completed');
  const replay = await ctx.runner.run(ctx.signal);
  assert.equal(replay.status, 'replayed');
  assert.equal(ctx.getExecutorCalls(), 1);
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.load()).revision, 1);
});

test('stale signal is denied by the risk gate and writes no paper state', async () => {
  const ctx = await setup({ stale: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'denied');
  assert.ok(result.reasons.includes('STALE_DATA'));
  assert.equal(ctx.getExecutorCalls(), 0);
  assert.equal(await ctx.store.load(), null);
  assert.equal((await ctx.store.listIntents())[0].status, 'rejected');
  assert.match(ctx.calls.finish[0].outputRef, /RISK_DENIED/);
});

test('durable kill switch denies before any task is claimed', async () => {
  const ctx = await setup({ killSwitch: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'denied');
  assert.ok(result.reasons.includes('KILL_SWITCH_ON'));
  assert.equal(ctx.calls.claim, 0);
  assert.equal(ctx.getExecutorCalls(), 0);
});

test('non-paper task type and expired lease fail closed', async () => {
  const wrongType = await setup({ taskType: 'trade.live' });
  const deniedType = await wrongType.runner.run(wrongType.signal);
  assert.equal(deniedType.status, 'denied');
  assert.ok(deniedType.reasons.includes('TASK_TYPE_NOT_ALLOWED'));
  assert.equal(wrongType.getExecutorCalls(), 0);
  assert.equal(wrongType.calls.finish[0].success, false);

  const expired = await setup({ leaseExpired: true });
  const deniedLease = await expired.runner.run(expired.signal);
  assert.equal(deniedLease.status, 'denied');
  assert.ok(deniedLease.reasons.includes('LEASE_EXPIRED'));
  assert.equal(expired.getExecutorCalls(), 0);
});

test('malformed signal and invalid configuration cannot start a cycle', async () => {
  const ctx = await setup();
  const denied = await ctx.runner.run({ ...ctx.signal, task_id: 'wrong-task' });
  assert.equal(denied.status, 'denied');
  assert.ok(denied.reasons.includes('SIGNAL_CONTRACT_INVALID'));
  assert.equal(ctx.getExecutorCalls(), 0);
  const { PaperTaskRunner } = ctx;
  assert.throws(() => new PaperTaskRunner({}), /PAPER_RUNNER_INVALID_CONFIG/);
});


test('legacy split intent fill and state are not accepted as an atomic replay', async () => {
  const ctx = await setup();
  const execution = await ctx.executor({ signal: ctx.signal });
  await ctx.store.recordIntent({
    idempotency_key: TASK_ID + ':paper-cycle', intent_id: TASK_ID, symbol: 'BTCUSDT',
    side: 'ENTRY_LONG', reference_price: 100, quantity: execution.fill.quantity,
    created_at: new Date(NOW).toISOString(), provenance_ref: ctx.signal.provenance_ref, status: 'recorded',
  });
  await ctx.store.recordFill(execution.fill);
  await ctx.store.save(execution.state);
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'denied');
  assert.ok(result.reasons.includes('PAPER_PARTIAL_COMMIT_DETECTED'));
  assert.equal(ctx.getExecutorCalls(), 1);
  assert.equal(ctx.calls.finish.at(-1).success, false);
  assert.equal(await ctx.store.getCommittedCycle(TASK_ID + ':paper-cycle'), null);
});


test('pause and kill switch controls block claim before paper execution', async () => {
  for (const options of [{ paused: true }, { durablePaused: true }, { controlKillSwitch: true }, { killSwitch: true }]) {
    const ctx = await setup(options);
    const result = await ctx.runner.run(ctx.signal);
    assert.equal(result.status, 'denied');
    assert.equal(ctx.calls.claim, 0);
    assert.equal(ctx.getExecutorCalls(), 0);
    assert.equal(await ctx.store.load(), null);
  }
});

test('stale fencing token at start and heartbeat loss fail closed before execution', async () => {
  const staleStart = await setup({ startRejected: true });
  const startResult = await staleStart.runner.run(staleStart.signal);
  assert.equal(startResult.status, 'denied');
  assert.ok(startResult.reasons.includes('LEASE_FENCING_REJECTED'));
  assert.equal(staleStart.getExecutorCalls(), 0);

  const lostHeartbeat = await setup({ heartbeatRejected: true });
  const heartbeatResult = await lostHeartbeat.runner.run(lostHeartbeat.signal);
  assert.equal(heartbeatResult.status, 'denied');
  assert.ok(heartbeatResult.reasons.includes('HEARTBEAT_REJECTED'));
  assert.equal(lostHeartbeat.getExecutorCalls(), 0);
  assert.equal(await lostHeartbeat.store.load(), null);
});

test('atomic commit failure leaves no partial paper effects and a retry can complete', async () => {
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

test('commit survives lost finalization; replay reconciles without duplicate fill or balance drift', async () => {
  const ctx = await setup({ finishRejected: true });
  const first = await ctx.runner.run(ctx.signal);
  assert.equal(first.status, 'failure');
  assert.ok(first.reasons.includes('TASK_FINALIZE_REJECTED_AFTER_COMMIT'));
  const committed = await ctx.store.getCommittedCycle(TASK_ID + ':paper-cycle');
  assert.ok(committed);
  assert.equal(committed.revision, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  const firstState = await ctx.store.load();

  ctx.options.finishRejected = false;
  const replay = await ctx.runner.run(ctx.signal);
  assert.equal(replay.status, 'replayed');
  assert.equal(ctx.getExecutorCalls(), 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.load()).revision, firstState.revision);
  assert.deepEqual((await ctx.store.load()).state, firstState.state);
});

test('concurrent duplicate ticks commit one durable fill and one state revision', async () => {
  const ctx = await setup();
  const results = await Promise.all([
    ctx.runner.run(ctx.signal),
    ctx.runner.run(ctx.signal),
  ]);
  assert.ok(results.every((result) => ['completed', 'replayed', 'failure'].includes(result.status)));
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.getCommittedCycle(TASK_ID + ':paper-cycle')).revision, 1);
  assert.equal((await ctx.store.load()).revision, 1);
});


test('audit persistence failure after commit does not reverse finalized task or paper cycle', async () => {
  const ctx = await setup({ auditRejected: true });
  const result = await ctx.runner.run(ctx.signal);
  assert.equal(result.status, 'completed');
  assert.ok(result.reasons.includes('AUDIT_WRITE_FAILED'));
  assert.equal(ctx.calls.finish.length, 1);
  assert.equal(ctx.calls.finish[0].success, true);
  assert.equal((await ctx.store.listIntents()).length, 1);
  assert.equal((await ctx.store.listFills()).length, 1);
  assert.equal((await ctx.store.load()).revision, 1);
});

test('thrown task finalization RPC is reported as failure and committed cycle remains replayable', async () => {
  const ctx = await setup({ finishThrows: true });
  const first = await ctx.runner.run(ctx.signal);
  assert.equal(first.status, 'failure');
  assert.ok(first.reasons.includes('TASK_FINALIZE_REJECTED_AFTER_COMMIT'));
  assert.equal((await ctx.store.listFills()).length, 1);
  ctx.options.finishThrows = false;
  const replay = await ctx.runner.run(ctx.signal);
  assert.equal(replay.status, 'replayed');
  assert.equal(ctx.getExecutorCalls(), 1);
  assert.equal((await ctx.store.listFills()).length, 1);
});


test('preflight denials report rejected finalization instead of silently dropping it', async () => {
  for (const options of [
    { invalidSignal: true, finishRejected: true },
    { leaseExpired: true, finishRejected: true },
    { taskType: 'unexpected.task', finishRejected: true },
  ]) {
    const ctx = await setup(options);
    const result = await ctx.runner.run(ctx.signal);
    assert.equal(result.status, 'denied');
    assert.ok(result.reasons.includes('TASK_FINALIZE_REJECTED'));
    assert.equal(ctx.getExecutorCalls(), 0);
  }
});
