'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NOW = 1_780_000_000_000;
const TASK_ID = '77777777-7777-4777-8777-777777777777';

async function modules() {
  const [adapter, storeModule, runnerModule] = await Promise.all([
    import('../src/paper/nexus-worker-rpc.mts'),
    import('../src/paper/durable-store.mts'),
    import('../src/paper/task-runner.mts'),
  ]);
  return { adapter, storeModule, runnerModule };
}

async function durableStore(storeModule) {
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-wrpc-'));
  const store = storeModule.createPaperDurableStore({
    dir,
    fs: {
      readFile: (p) => realFs.readFile(p, 'utf8'), writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
      rename: (p, t) => realFs.rename(p, t), mkdir: (p) => realFs.mkdir(p, { recursive: true }),
    },
    now: () => new Date(NOW).toISOString(),
  });
  await store.initialize();
  return store;
}

const OPEN_CONTROLS = {
  worker_enabled: true, paused: false, kill_switch: false,
  autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1,
};

function fakeClient(options = {}) {
  const calls = [];
  const task = {
    task_id: options.badTask ? 'not-a-uuid' : TASK_ID, task_type: options.taskType || 'paper.cycle',
    autonomy_stage: 'observe', fencing_token: 9, lease_owner: '',
    lease_expires_at_ms: NOW + 90_000, attempt_count: 1, max_attempts: 3, status: 'claimed',
  };
  return {
    calls,
    async rpc(name, params) {
      calls.push({ name, params });
      if (options.fail) throw new Error('network down');
      if (options.rpcError) return { error: { message: 'denied' } };
      if (name === 'nexus_claim_task') return { data: options.noTask ? null : [task] };
      return { data: options.falseResult ? false : true };
    },
  };
}

test('controls default fail closed and only an explicit Rp0 snapshot enables the worker', async () => {
  const { adapter } = await modules();
  const store = await durableStore((await modules()).storeModule);
  const denied = adapter.createNexusWorkerRpc({ client: fakeClient(), store, now: () => NOW });
  assert.deepEqual(await denied.controls(), {
    worker_enabled: false, paused: true, kill_switch: true,
    autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1,
  });
  const enabled = adapter.createNexusWorkerRpc({
    client: fakeClient(), store, now: () => NOW, controlsProvider: async () => OPEN_CONTROLS,
  });
  assert.deepEqual(await enabled.controls(), OPEN_CONTROLS);
});

test('claim/start/heartbeat/finish map to canonical RPC names with strict arguments', async () => {
  const { adapter } = await modules();
  const store = await durableStore((await modules()).storeModule);
  await store.setControl({ paused: false, kill_switch: false }, 'bos', 'rpc integration test');
  const client = fakeClient();
  const rpc = adapter.createNexusWorkerRpc({ client, store, now: () => NOW });
  const task = await rpc.claim('paper-worker', 90, NOW);
  assert.equal(task.task_id, TASK_ID);
  assert.equal(client.calls[0].name, 'nexus_claim_task');
  assert.deepEqual(client.calls[0].params, { p_worker: 'paper-worker', p_lease_seconds: 90 });
  assert.equal(await rpc.start(task, 'paper-worker', 9, 90, NOW), true);
  assert.equal(client.calls[1].name, 'nexus_start_task');
  assert.equal(client.calls[1].params.p_fencing_token, 9);
  assert.equal(await rpc.heartbeat(task, 'paper-worker', 9, 90, NOW), true);
  assert.equal(client.calls[2].name, 'nexus_heartbeat_task');
  assert.equal(await rpc.finish(task, 'paper-worker', 9, true, 'revision:1', null, NOW), true);
  assert.equal(client.calls[3].params.p_success, true);
  assert.equal(client.calls[3].params.p_output_ref, 'revision:1');
});

test('malformed claim, RPC errors and non-true booleans fail closed', async () => {
  const { adapter } = await modules();
  const store = await durableStore((await modules()).storeModule);
  const bad = adapter.createNexusWorkerRpc({ client: fakeClient({ badTask: true }), store, now: () => NOW });
  assert.equal(await bad.claim('paper-worker', 90, NOW), null);
  const failing = adapter.createNexusWorkerRpc({ client: fakeClient({ fail: true }), store, now: () => NOW });
  await assert.rejects(() => failing.claim('paper-worker', 90, NOW), /NEXUS_RPC_UNAVAILABLE/);
  const erroring = adapter.createNexusWorkerRpc({ client: fakeClient({ rpcError: true }), store, now: () => NOW });
  await assert.rejects(() => erroring.claim('paper-worker', 90, NOW), /NEXUS_RPC_ERROR/);
  const falseRpc = adapter.createNexusWorkerRpc({ client: fakeClient({ falseResult: true }), store, now: () => NOW });
  const falseTask = await falseRpc.claim('paper-worker', 90, NOW);
  assert.equal(await falseRpc.start(falseTask, 'paper-worker', 9, 90, NOW), false);
});

test('effect ledger and audit are durable across adapter restarts', async () => {
  const { adapter } = await modules();
  const store = await durableStore((await modules()).storeModule);
  const first = adapter.createNexusWorkerRpc({ client: fakeClient(), store, now: () => NOW });
  assert.equal(await first.hasEffect(TASK_ID, 'relay.report'), false);
  assert.equal(await first.recordEffect(TASK_ID, 'relay.report'), true);
  assert.equal(await first.recordEffect(TASK_ID, 'relay.report'), false);
  await first.audit({ action: 'task.finish', task_id: TASK_ID, outcome: 'success', detail: 'revision:1' });
  const restarted = adapter.createNexusWorkerRpc({ client: fakeClient(), store, now: () => NOW });
  assert.equal(await restarted.hasEffect(TASK_ID, 'relay.report'), true);
  assert.ok((await store.listAudit()).some((event) => event.id.startsWith(TASK_ID)));
});

test('PaperTaskRunner can run one cycle through the canonical RPC adapter', async () => {
  const { adapter, runnerModule } = await modules();
  const store = await durableStore((await modules()).storeModule);
  await store.setControl({ paused: false, kill_switch: false }, 'bos', 'rpc integration test');
  const client = fakeClient();
  const rpc = adapter.createNexusWorkerRpc({
    client, store, now: () => NOW, controlsProvider: async () => OPEN_CONTROLS,
  });
  const position = {
    id: 'paper-position-rpc', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
    entryPrice: 100.01, marginUsd: 1, notionalUsd: 3, quantity: 3 / 100.01,
    takeProfitPrice: 110, stopLossPrice: 95, openedAt: NOW, score: 0.5,
    kellyFraction: 0.05, marginMode: 'ISOLATED', leverage: 3,
    referenceEntryPrice: 100, entryFeeUsd: 0.0012, entrySlippageUsd: 0.003,
  };
  const runner = new runnerModule.PaperTaskRunner({
    rpc, store, now: () => NOW, max_exposure: 0.1,
    executor: async (request) => ({
      state: {
        status: 'SIGNAL_CONFIRMED', equityUsd: 100, realisedPnlUsd: 0,
        openPositions: [position], log: [], equityCurve: [], lastEvaluatedAt: NOW,
        paperOnly: true, liveTrading: false,
      },
      fill: {
        fill_id: request.signal.task_id + ':paper-fill', intent_id: request.signal.task_id,
        symbol: 'BTCUSDT', side: 'ENTRY_LONG', quantity: position.quantity,
        reference_price: 100, execution_price: 100.01, fee_usd: 0.0012,
        slippage_usd: 0.003, realized_pnl_usd: 0, margin_usd: 1,
        leverage: 3, notional_usd: 3, position_id: position.id,
        timestamp: new Date(NOW).toISOString(), provenance_ref: request.signal.provenance_ref,
      },
    }),
  });
  const result = await runner.run({
    task_id: TASK_ID, symbol: 'BTCUSDT', direction: 'LONG', compositeAlphaScore: 0.5,
    reference_price: 100, as_of: new Date(NOW - 1_000).toISOString(),
    provenance_ref: 'issue-287', valid: true,
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.revision, 1);
  assert.ok(client.calls.some((call) => call.name === 'nexus_finish_task'));
  assert.equal((await store.listIntents()).length, 1);
});
