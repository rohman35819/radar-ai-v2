'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NOW = 1_760_000_000_000;
const TASK_ID = '22222222-2222-4222-8222-222222222222';

async function modules() {
  const [accounting, storeModule, runnerModule] = await Promise.all([
    import('../src/paper/accounting.mts'),
    import('../src/paper/durable-store.mts'),
    import('../src/paper/task-runner.mts'),
  ]);
  return { accounting, storeModule, runnerModule };
}

async function durableStore(storeModule, now = NOW) {
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-fees-'));
  const store = storeModule.createPaperDurableStore({
    dir,
    fs: {
      readFile: (p) => realFs.readFile(p, 'utf8'),
      writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
      rename: (p, t) => realFs.rename(p, t),
      mkdir: (p) => realFs.mkdir(p, { recursive: true }),
    },
    now: () => new Date(now).toISOString(),
  });
  await store.initialize();
  await store.setControl({ paused: false, kill_switch: false }, 'bos', 'fee test');
  return store;
}

function makeFill(id, side, reference, execution, quantity, fee, slip, pnl = 0) {
  return {
    fill_id: id, intent_id: id.split(':')[0], symbol: 'BTCUSDT', side, quantity,
    reference_price: reference, execution_price: execution, fee_usd: fee, slippage_usd: slip,
    realized_pnl_usd: pnl, margin_usd: 33.33666667, leverage: 3, notional_usd: 100.01,
    position_id: 'paper-position-1', timestamp: new Date(NOW).toISOString(), provenance_ref: 'issue-287',
  };
}

test('entry and exit execution costs are deterministic and fail closed', async () => {
  const { accounting } = await modules();
  const entry = accounting.computeExecution(100, 1, 'ENTRY_LONG', 4, 1);
  const exit = accounting.computeExecution(110, 1, 'EXIT', 4, 1);
  assert.equal(entry.execution_price, 100.01);
  assert.ok(Math.abs(exit.execution_price - 109.989) < 1e-9);
  assert.ok(Math.abs(entry.fee_usd - 0.040004) < 1e-9);
  assert.ok(Math.abs(entry.slippage_usd - 0.01) < 1e-9);
  assert.equal(accounting.computeExecution(0, 1, 'ENTRY_LONG', 4, 1), null);
  assert.equal(accounting.computeExecution(100, 1, 'ENTRY_LONG', -1, 1), null);
  assert.equal(accounting.computeExecution(100, 1, 'BUY', 4, 1), null);
  const shortEntry = accounting.computeExecution(100, 1, 'ENTRY_SHORT', 4, 1);
  const shortExit = accounting.computeExecution(100, 1, 'EXIT', 4, 1, 'SHORT');
  assert.equal(shortEntry.execution_price, 99.99);
  assert.equal(shortExit.execution_price, 100.01);
  assert.ok(shortEntry.fee_usd > 0 && shortExit.fee_usd > 0);
});

test('account summary computes cash, fees, slippage, PnL and rejects double fills', async () => {
  const { accounting } = await modules();
  const entry = accounting.computeExecution(100, 1, 'ENTRY_LONG', 4, 1);
  const exit = accounting.computeExecution(110, 1, 'EXIT', 4, 1);
  const fills = [
    makeFill('a:paper-fill', 'ENTRY_LONG', 100, entry.execution_price, 1, entry.fee_usd, entry.slippage_usd),
    makeFill('a:paper-fill-exit', 'EXIT', 110, exit.execution_price, 1, exit.fee_usd, exit.slippage_usd, exit.execution_price - entry.execution_price),
  ];
  const summary = accounting.summarizeAccount(fills, 1000);
  assert.equal(summary.fill_count, 2);
  assert.ok(summary.fees_usd > 0.08 && summary.fees_usd < 0.09);
  assert.ok(Math.abs(summary.slippage_usd - 0.021) < 1e-9);
  assert.ok(summary.realised_pnl_usd > 9.8 && summary.realised_pnl_usd < 10);
  assert.ok(summary.cash_usd > 1000 && summary.cash_usd < 1010);
  assert.equal(summary.open_notional_usd, 0);
  assert.equal(accounting.summarizeAccount([...fills, fills[0]], 1000), null);
});

test('reconciliation matches balanced ledger and reports missing/unexpected/mismatch', async () => {
  const { accounting } = await modules();
  const intent = {
    idempotency_key: 'a:paper-cycle', intent_id: 'a', symbol: 'BTCUSDT', side: 'ENTRY_LONG',
    reference_price: 100, quantity: 1, created_at: new Date(NOW).toISOString(),
    provenance_ref: 'issue-287', status: 'recorded',
  };
  const fill = makeFill('a:paper-fill', 'ENTRY_LONG', 100, 100.01, 1, 0.4, 0.01);
  const balanced = accounting.reconcileLedger([intent], [fill]);
  assert.equal(balanced.balanced, true);
  assert.deepEqual(balanced.matched, ['a']);
  const missing = accounting.reconcileLedger([intent], []);
  assert.equal(missing.balanced, false);
  assert.deepEqual(missing.missing, ['a']);
  const unexpected = accounting.reconcileLedger([], [fill]);
  assert.deepEqual(unexpected.unexpected, ['a']);
  const mismatch = accounting.reconcileLedger([intent], [{ ...fill, side: 'EXIT' }]);
  assert.deepEqual(mismatch.mismatched[0].fields, ['side']);
  const doubled = accounting.reconcileLedger([intent], [fill, fill]);
  assert.equal(doubled.balanced, false);
  assert.deepEqual(doubled.mismatched[0].fields, ['duplicate_fill']);
});

test('durable fill ledger rejects replay with conflicting content', async () => {
  const { storeModule } = await modules();
  const store = await durableStore(storeModule);
  const fill = makeFill('b:paper-fill', 'ENTRY_LONG', 100, 100.01, 1, 0.4, 0.01);
  assert.equal((await store.recordFill(fill)).duplicate, false);
  assert.equal((await store.recordFill(fill)).duplicate, true);
  assert.equal((await store.listFills()).length, 1);
  await assert.rejects(() => store.recordFill({ ...fill, fee_usd: 9 }), (e) => e.code === 'PAPER_STORE_FILL_CONFLICT');
});

test('paper runner persists an idempotent fee/slippage fill on a completed cycle', async () => {
  const { storeModule, runnerModule } = await modules();
  const store = await durableStore(storeModule);
  const rpc = {
    async controls() {
      return { worker_enabled: true, paused: false, kill_switch: false, autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1 };
    },
    async claim() {
      return {
        task_id: TASK_ID, task_type: 'paper.cycle', autonomy_stage: 'observe', fencing_token: 3,
        lease_owner: '', lease_expires_at_ms: NOW + 90_000, attempt_count: 1, max_attempts: 3, status: 'claimed',
      };
    },
    async start() { return true; },
    async heartbeat() { return true; },
    async finish() { return true; },
    async hasEffect() { return false; },
    async recordEffect() { return true; },
    async audit() {},
  };
  const runner = new runnerModule.PaperTaskRunner({
    rpc, store, now: () => NOW, fee_bps: 4, slippage_bps: 1,
    executor: async () => ({
      state: {
        status: 'SIGNAL_CONFIRMED', equityUsd: 100, realisedPnlUsd: 0,
        openPositions: [{ id: 'paper-position-1', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
          entryPrice: 100.01, marginUsd: 1, notionalUsd: 3, quantity: 3 / 100.01,
          takeProfitPrice: 110, stopLossPrice: 95, openedAt: NOW, score: 0.05, kellyFraction: 0.05,
          marginMode: 'ISOLATED', leverage: 3, referenceEntryPrice: 100, entryFeeUsd: 0.0012, entrySlippageUsd: 0.003 }],
        log: [], equityCurve: [], lastEvaluatedAt: NOW, paperOnly: true, liveTrading: false,
      },
      fill: {
        fill_id: `${TASK_ID}:paper-fill`, intent_id: TASK_ID, symbol: 'BTCUSDT', side: 'ENTRY_LONG',
        quantity: 3 / 100.01, reference_price: 100, execution_price: 100.01,
        fee_usd: 0.0012, slippage_usd: 0.003, realized_pnl_usd: 0,
        margin_usd: 1, leverage: 3, notional_usd: 3, position_id: 'paper-position-1',
        timestamp: new Date(NOW).toISOString(), provenance_ref: 'issue-287',
      },
    }),
  });
  const signal = {
    task_id: TASK_ID, symbol: 'BTCUSDT', direction: 'LONG', compositeAlphaScore: 0.05,
    reference_price: 100, as_of: new Date(NOW - 1_000).toISOString(),
    provenance_ref: 'issue-287', valid: true,
  };
  assert.equal((await runner.run(signal)).status, 'completed');
  const fills = await store.listFills();
  assert.equal(fills.length, 1);
  assert.equal(fills[0].execution_price, 100.01);
  assert.ok(fills[0].fee_usd > 0 && fills[0].slippage_usd > 0);
  assert.equal((await runner.run(signal)).status, 'replayed');
  assert.equal((await store.listFills()).length, 1);
});
