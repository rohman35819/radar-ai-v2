'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NOW = 1_770_000_000_000;
const TASK_ID = '44444444-4444-4444-8444-444444444444';
const ENGINE_CONFIG = {
  startingEquityUsd: 10_000, maxActivePositions: 1, cooldownMs: 0,
  minMarginUsd: 1, minFractionWhenConfirmed: 0.01, maxMarginFractionPerTrade: 0.5,
  minBookLiquidityUsd: 1, maxSpreadBps: 50, requireOrderBook: true,
  signalThreshold: 0.1, maxDataAgeMs: 120_000, leverage: 3, feeBpsPerSide: 4,
  takeProfitPct: 0.1, stopLossPct: 0.05, useAtrTakeProfit: false,
};

async function modules() {
  const [storeModule, runnerModule, executorModule, accounting] = await Promise.all([
    import('../src/paper/durable-store.mts'),
    import('../src/paper/task-runner.mts'),
    import('../src/paper/paper-cycle-executor.mts'),
    import('../src/paper/accounting.mts'),
  ]);
  return { storeModule, runnerModule, executorModule, accounting };
}

async function storeFor(storeModule) {
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-cycle-'));
  const store = storeModule.createPaperDurableStore({
    dir,
    fs: {
      readFile: (p) => realFs.readFile(p, 'utf8'), writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
      rename: (p, t) => realFs.rename(p, t), mkdir: (p) => realFs.mkdir(p, { recursive: true }),
    },
    now: () => new Date(NOW).toISOString(),
  });
  await store.initialize();
  await store.setControl({ paused: false, kill_switch: false }, 'bos', 'engine cycle test');
  return store;
}

function rpcFor(taskId = TASK_ID) {
  const effects = new Set();
  const calls = { finish: [] };
  return {
    effects, calls,
    async controls() {
      return { worker_enabled: true, paused: false, kill_switch: false, autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1 };
    },
    async claim() {
      return { task_id: taskId, task_type: 'paper.cycle', autonomy_stage: 'observe', fencing_token: 5,
        lease_owner: '', lease_expires_at_ms: NOW + 90_000, attempt_count: 1, max_attempts: 3, status: 'claimed' };
    },
    async start() { return true; },
    async heartbeat() { return true; },
    async finish(t, w, token, success, outputRef) { calls.finish.push({ success, outputRef }); return true; },
    async hasEffect(id, key) { return effects.has(`${id}:${key}`); },
    async recordEffect(id, key) { const k = `${id}:${key}`; if (effects.has(k)) return false; effects.add(k); return true; },
    async audit() {},
  };
}

function signal(direction, price, score = 0.9, taskId = TASK_ID) {
  return {
    task_id: taskId, symbol: 'BTCUSDT', direction, compositeAlphaScore: score,
    reference_price: price, as_of: new Date(NOW - 1_000).toISOString(),
    source_task_id: '99999999-9999-4999-8999-999999999999',
    provenance_ref: '99999999-9999-4999-8999-999999999999', valid: true,
  };
}

test('engine-backed executor opens, protects and closes a paper position with durable recovery', async () => {
  const { storeModule, runnerModule, executorModule } = await modules();
  const store = await storeFor(storeModule);
  const runner = new runnerModule.PaperTaskRunner({
    rpc: rpcFor(), store, now: () => NOW, max_exposure: 1,
    executor: executorModule.createEngineBackedPaperExecutor({ store, engineConfig: ENGINE_CONFIG }),
  });
  const entered = await runner.run(signal('LONG', 100));
  assert.equal(entered.status, 'completed');
  const afterEntry = await store.load();
  assert.equal(afterEntry.state.openPositions.length, 1);
  assert.equal(afterEntry.state.openPositions[0].symbol, 'BTCUSDT');
  assert.equal(afterEntry.state.openPositions[0].leverage, 3);
  assert.ok(Math.abs(afterEntry.state.openPositions[0].notionalUsd
    - afterEntry.state.openPositions[0].marginUsd * 3) < 1e-8);
  assert.ok(afterEntry.state.openPositions[0].notionalUsd <= 1_000);
  assert.ok(afterEntry.state.openPositions[0].stopLossPrice < afterEntry.state.openPositions[0].entryPrice);
  assert.ok(afterEntry.state.openPositions[0].takeProfitPrice > afterEntry.state.openPositions[0].entryPrice);
  const entryFills = await store.listFills();
  assert.equal(entryFills.length, 1);
  assert.equal(entryFills[0].quantity, afterEntry.state.openPositions[0].quantity);
  assert.equal(entryFills[0].position_id, afterEntry.state.openPositions[0].id);
  assert.equal(entryFills[0].margin_usd, afterEntry.state.openPositions[0].marginUsd);
  assert.equal(entryFills[0].leverage, 3);
  assert.equal(entryFills[0].notional_usd, afterEntry.state.openPositions[0].notionalUsd);
  assert.ok(entryFills[0].execution_price > entryFills[0].reference_price);
  assert.ok(entryFills[0].fee_usd > 0);

  const exitTask = '55555555-5555-4555-8555-555555555555';
  const exited = await new runnerModule.PaperTaskRunner({
    rpc: rpcFor(exitTask), store, now: () => NOW, max_exposure: 1,
    executor: executorModule.createEngineBackedPaperExecutor({ store, engineConfig: ENGINE_CONFIG }),
  }).run(signal('NEUTRAL', 112, 0, exitTask));
  assert.equal(exited.status, 'completed');
  const afterExit = await store.load();
  assert.equal(afterExit.state.openPositions.length, 0);
  assert.equal(afterExit.state.log.length, 1);
  assert.ok(afterExit.state.realisedPnlUsd > 0);
  assert.equal(afterExit.state.log[0].reason, 'TAKE_PROFIT');
  const allFills = await store.listFills();
  assert.equal(allFills.length, 2);
  assert.equal(allFills[1].side, 'EXIT');
  assert.equal(allFills[1].quantity, entryFills[0].quantity);
  assert.ok(allFills[1].execution_price < allFills[1].reference_price);
  assert.ok(allFills[1].realized_pnl_usd > 0);
});

test('restart hydrates the same engine and does not invent a new entry', async () => {
  const { storeModule, runnerModule, executorModule } = await modules();
  const store = await storeFor(storeModule);
  const first = new runnerModule.PaperTaskRunner({
    rpc: rpcFor(), store, now: () => NOW, max_exposure: 1,
    executor: executorModule.createEngineBackedPaperExecutor({ store, engineConfig: ENGINE_CONFIG }),
  });
  assert.equal((await first.run(signal('LONG', 100))).status, 'completed');
  const firstState = (await store.load()).state;

  const restartTask = '66666666-6666-4666-8666-666666666666';
  const restarted = new runnerModule.PaperTaskRunner({
    rpc: rpcFor(restartTask), store, now: () => NOW, max_exposure: 1,
    executor: executorModule.createEngineBackedPaperExecutor({ store, engineConfig: ENGINE_CONFIG }),
  });
  const afterRestart = await restarted.run(signal('LONG', 101, 0.9, restartTask));
  assert.equal(afterRestart.status, 'completed');
  const state = (await store.load()).state;
  assert.equal(state.openPositions.length, 1);
  assert.equal(state.openPositions[0].id, firstState.openPositions[0].id);
  assert.equal(state.openPositions[0].entryPrice, firstState.openPositions[0].entryPrice);
  assert.equal(state.openPositions[0].takeProfitPrice, firstState.openPositions[0].takeProfitPrice);
});

test('FIFO position ledger computes realised and unrealised PnL and fails closed', async () => {
  const { storeModule, accounting } = await modules();
  const store = await storeFor(storeModule);
  const fillEntry = {
    fill_id: 'entry:paper-fill', intent_id: 'entry', symbol: 'BTCUSDT', side: 'ENTRY', quantity: 1,
    reference_price: 100, execution_price: 100.01, fee_usd: 0.04, slippage_usd: 0.01,
    realized_pnl_usd: 0, timestamp: new Date(NOW).toISOString(), provenance_ref: 'issue-287',
  };
  const fillExit = { ...fillEntry, fill_id: 'exit:paper-fill', intent_id: 'exit', side: 'EXIT', reference_price: 110, execution_price: 109.99, fee_usd: 0.04, realized_pnl_usd: 0 };
  await store.recordFill(fillEntry);
  const open = accounting.computePositionLedger([fillEntry], { BTCUSDT: 110 }, 1000);
  assert.equal(open.open_positions.length, 1);
  assert.ok(Math.abs(open.unrealized_pnl_usd - 9.99) < 1e-9);
  const closed = accounting.computePositionLedger([fillEntry, fillExit], { BTCUSDT: 110 }, 1000);
  assert.equal(closed.open_positions.length, 0);
  assert.ok(closed.realised_pnl_usd > 9 && closed.realised_pnl_usd < 10);
  assert.equal(closed.fees_usd, 0.08);
  assert.equal(accounting.computePositionLedger([fillEntry], {}, 1000), null);
  assert.equal(accounting.computePositionLedger([fillExit], { BTCUSDT: 110 }, 1000), null);
});
