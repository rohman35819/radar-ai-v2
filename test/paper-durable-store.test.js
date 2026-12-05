'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function modules() {
  const [storeModule, feeder] = await Promise.all([
    import('../src/paper/durable-store.mts'),
    import('../src/quant/quantFeeder.ts'),
  ]);
  return { storeModule, feeder };
}

function fsAdapter(overrides = {}) {
  return {
    readFile: (p) => realFs.readFile(p, 'utf8'),
    writeFile: (p, data) => realFs.writeFile(p, data, 'utf8'),
    rename: (p, to) => realFs.rename(p, to),
    mkdir: (p) => realFs.mkdir(p, { recursive: true }),
    ...overrides,
  };
}

async function tempStore(options = {}) {
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-paper-'));
  const { storeModule } = await modules();
  const store = storeModule.createPaperDurableStore({
    dir, fs: fsAdapter(options.fs), now: () => '2026-12-05T00:00:00.000Z',
  });
  return { dir, store, StoreError: storeModule.PaperDurableError };
}

const CONFIG = {
  startingEquityUsd: 10_000, maxActivePositions: 1, cooldownMs: 0,
  minMarginUsd: 1, minFractionWhenConfirmed: 0.05, maxMarginFractionPerTrade: 0.5,
  minBookLiquidityUsd: 1, maxSpreadBps: 50, requireOrderBook: true,
  signalThreshold: 0.1, maxDataAgeMs: 120_000, leverage: 3, feeBpsPerSide: 4,
  takeProfitPct: 0.1, stopLossPct: 0.05, useAtrTakeProfit: false,
};

function market(price, timestamp) {
  return {
    symbol: 'BTCUSDT',
    ticker: { symbol: 'BTCUSDT', bidPrice: price * 0.9995, bidQty: 100, askPrice: price * 1.0005, askQty: 100 },
    orderBook: {
      bids: Array.from({ length: 10 }, (_, i) => ({ price: price * (0.9995 - i * 0.0001), qty: 100 })),
      asks: Array.from({ length: 10 }, (_, i) => ({ price: price * (1.0005 + i * 0.0001), qty: 100 })),
    },
    candlesByTimeframe: { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] },
    lastPrice: price, updatedAt: timestamp,
  };
}

function snapshot(timestamp, direction = 'LONG') {
  return {
    symbol: 'BTCUSDT', timeframe: 'M5', compositeAlphaScore: direction === 'LONG' ? 0.9 : 0,
    categoryScores: { return_momentum_volatility: 0, mean_reversion_statarb: 0, simulation_greeks_risk: 0 },
    roleScores: { SIGNAL: 0, RISK_FILTER: 1, RET: 0, SIZING: 0 },
    riskFilterStrength: 1, sizingScore: 0, formulas: [],
    diagnostics: { atr: 0.2, kellyFraction: 0.05 },
    direction, evaluatedAt: timestamp, paperOnly: true, liveTrading: false,
  };
}

function intent(key, overrides = {}) {
  return {
    idempotency_key: key, intent_id: key.slice(0, 20), symbol: 'BTCUSDT', side: 'ENTRY_LONG',
    reference_price: 100, quantity: 0.01, created_at: '2026-12-05T00:00:00.000Z',
    provenance_ref: 'https://github.com/rohman35819/radar-ai-v2/issues/287',
    status: 'recorded', ...overrides,
  };
}

test('control gate defaults to paused + kill switch ON and persists an explicit unlock', async () => {
  const { store, StoreError } = await tempStore();
  assert.deepEqual(await store.initialize(), {
    paused: true, kill_switch: true, reason: 'initially disabled',
    changed_by: 'migration', changed_at: '2026-12-05T00:00:00.000Z',
  });
  const opened = await store.setControl({ paused: false, kill_switch: false }, 'bos', 'paper drill authorized');
  assert.equal(opened.kill_switch, false);
  assert.equal((await store.getControl()).paused, false);
  await assert.rejects(() => store.setControl({ kill_switch: false }, 'bos', 'sk-' + 'a'.repeat(24)), (e) => e instanceof StoreError && e.code === 'PAPER_STORE_INVALID_CONTROL');
});

test('paper state + positions survive save/load and hydrate into a fresh engine without duplicate entry', async () => {
  const { store } = await tempStore();
  const { feeder } = await modules();
  const start = 1_700_000_000_000;
  const first = new feeder.PaperExecutionEngine(CONFIG);
  first.evaluate(snapshot(start), market(100, start));
  const state = first.getState();
  assert.equal(state.openPositions.length, 1);
  const revision = await store.save(state);
  assert.equal(revision, 1);
  const loaded = await store.load();
  assert.equal(loaded.revision, 1);
  assert.equal(loaded.state.openPositions[0].id, state.openPositions[0].id);
  assert.equal(loaded.state.equityUsd, state.equityUsd);

  const recovered = new feeder.PaperExecutionEngine(CONFIG);
  recovered.hydrate(loaded.state);
  const events = recovered.evaluate(snapshot(start + 60_000), market(101, start + 60_000));
  assert.ok(!events.some((event) => event.type === 'ENTRY'));
  assert.equal(recovered.getState().openPositions.length, 1);
  assert.equal(recovered.getState().openPositions[0].id, state.openPositions[0].id);
  assert.equal(await store.save(recovered.getState()), 2);
});

test('restart recovery closes protected exit and persists realised PnL + audit trail', async () => {
  const { store } = await tempStore();
  const { feeder } = await modules();
  const start = 1_700_000_000_000;
  const original = new feeder.PaperExecutionEngine(CONFIG);
  original.evaluate(snapshot(start), market(100, start));
  await store.save(original.getState());

  const recovered = new feeder.PaperExecutionEngine(CONFIG);
  const loaded = await store.load();
  recovered.hydrate(loaded.state);
  const exitEvents = recovered.evaluate(snapshot(start + 60_000, 'NEUTRAL'), market(112, start + 60_000));
  assert.ok(exitEvents.some((event) => event.type === 'EXIT_TP'));
  const after = recovered.getState();
  assert.equal(after.openPositions.length, 0);
  assert.equal(after.log.length, 1);
  assert.ok(after.realisedPnlUsd > 0 && Number.isFinite(after.realisedPnlUsd));
  await store.save(after);
  await store.appendAudit({
    id: 'audit-entry-1', timestamp: '2026-12-05T00:00:00.000Z', event: 'fill_simulated',
    actor: 'paper-engine', detail: 'ENTRY simulated with fee and slippage',
  });
  const reloaded = await store.load();
  assert.equal(reloaded.state.log.length, 1);
  assert.equal(reloaded.state.realisedPnlUsd, after.realisedPnlUsd);
  assert.equal((await store.listAudit()).length, 1);
});

test('order intents are first-wins idempotent and conflicting replay fails closed', async () => {
  const { store, StoreError } = await tempStore();
  await store.initialize();
  const first = await store.recordIntent(intent('task-001-entry'));
  assert.equal(first.duplicate, false);
  const replay = await store.recordIntent(intent('task-001-entry'));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.record.intent_id, first.record.intent_id);
  assert.equal((await store.listIntents()).length, 1);
  await assert.rejects(() => store.recordIntent(intent('task-001-entry', { quantity: 0.02 })),
    (e) => e instanceof StoreError && e.code === 'PAPER_STORE_IDEMPOTENCY_CONFLICT');
});

test('corrupt control/state and live-trading snapshots are rejected, never silently reset', async () => {
  const { dir, store, StoreError } = await tempStore();
  await store.initialize();
  await store.save({ status: 'SCANNING', equityUsd: 100, realisedPnlUsd: 0, openPositions: [], log: [], equityCurve: [], lastEvaluatedAt: 0, paperOnly: true, liveTrading: false });
  await realFs.writeFile(path.join(dir, 'paper-control.json'), '{not-json');
  await assert.rejects(() => store.load(), (e) => e instanceof StoreError && e.code === 'PAPER_STORE_CONTROL_CORRUPT');
  await realFs.writeFile(path.join(dir, 'paper-control.json'), JSON.stringify({ paused: false, kill_switch: true, reason: 'x', changed_by: 'bos', changed_at: '2026-12-05T00:00:00.000Z' }));
  const state = { status: 'SCANNING', equityUsd: 100, realisedPnlUsd: 0, openPositions: [], log: [], equityCurve: [], lastEvaluatedAt: 0, paperOnly: true, liveTrading: false };
  await store.save(state);
  await assert.rejects(() => store.save({ ...state, liveTrading: true }), (e) => e instanceof StoreError && e.code === 'PAPER_STORE_INVALID_STATE');
  const { feeder } = await modules();
  const engine = new feeder.PaperExecutionEngine(CONFIG);
  assert.throws(() => engine.hydrate({ ...state, liveTrading: true }), (e) => e.code === 'PAPER_HYDRATE_LIVE_REJECTED');
});

test('atomic write failure leaves the previous durable state intact', async () => {
  let renames = 0;
  const failingFs = fsAdapter({
    rename: async (from, to) => {
      renames += 1;
      if (renames > 1) throw new Error('DISK_FULL');
      return realFs.rename(from, to);
    },
  });
  const { store, StoreError } = await tempStore({ fs: failingFs });
  const state = { status: 'SCANNING', equityUsd: 100, realisedPnlUsd: 0, openPositions: [], log: [], equityCurve: [], lastEvaluatedAt: 0, paperOnly: true, liveTrading: false };
  assert.equal(await store.save(state), 1);
  const changed = { ...state, equityUsd: 200 };
  await assert.rejects(() => store.save(changed), (e) => e instanceof StoreError && e.code === 'PAPER_STORE_WRITE_FAILED');
  const loaded = await store.load();
  assert.equal(loaded.state.equityUsd, 100);
  assert.equal(loaded.revision, 1);
});

test('paper cycle commit atomically persists matching intent, actual fill and engine state across process restart', async () => {
  const { dir, store } = await tempStore();
  const { feeder } = await modules();
  const start = 1_700_000_000_000;
  const engine = new feeder.PaperExecutionEngine(CONFIG);
  engine.evaluate(snapshot(start), market(100, start));
  const state = engine.getState();
  const position = state.openPositions[0];
  const taskId = 'atomic-paper-task-001';
  const intentRow = {
    idempotency_key: taskId + ':paper-cycle', intent_id: taskId, symbol: position.symbol,
    side: 'ENTRY_LONG', reference_price: 100, quantity: position.quantity,
    created_at: '2026-12-05T00:00:00.000Z', provenance_ref: 'issue-287', status: 'recorded',
  };
  const fill = {
    fill_id: taskId + ':paper-fill', intent_id: taskId, symbol: position.symbol,
    side: 'ENTRY_LONG', quantity: position.quantity, reference_price: 100,
    execution_price: position.entryPrice, fee_usd: position.entryFeeUsd,
    slippage_usd: position.entrySlippageUsd, realized_pnl_usd: 0,
    margin_usd: position.marginUsd, leverage: position.leverage, notional_usd: position.notionalUsd,
    position_id: position.id, timestamp: '2026-12-05T00:00:00.000Z', provenance_ref: 'issue-287',
  };
  const committed = await store.commitCycle({ intent: intentRow, fill, state });
  assert.equal(committed.revision, 1);
  assert.equal(committed.duplicate, false);
  const loaded = await store.load();
  assert.equal(loaded.revision, 1);
  assert.equal(loaded.state.openPositions[0].quantity, fill.quantity);
  assert.equal((await store.listIntents()).length, 1);
  assert.equal((await store.listFills()).length, 1);
  // Simulate a process restart: create a fresh store instance over the same durable directory.
  const { storeModule } = await modules();
  const restarted = storeModule.createPaperDurableStore({
    dir, fs: fsAdapter(), now: () => '2026-12-05T00:01:00.000Z',
  });
  const recovered = await restarted.load();
  assert.equal(recovered.revision, 1);
  assert.equal(recovered.state.openPositions[0].id, position.id);
  assert.equal((await restarted.getCommittedCycle(taskId + ':paper-cycle')).fill.fill_id, taskId + ':paper-fill');
  assert.equal((await restarted.listIntents()).length, 1);
  assert.equal((await restarted.listFills()).length, 1);
  const replay = await restarted.commitCycle({ intent: intentRow, fill, state });
  assert.deepEqual(replay, { revision: 1, duplicate: true });
});

test('failed atomic paper cycle write leaves no intent, fill or state behind', async () => {
  let failNextRename = false;
  const failingFs = fsAdapter({
    rename: async (from, to) => {
      if (failNextRename) { failNextRename = false; throw new Error('DISK_FULL'); }
      return realFs.rename(from, to);
    },
  });
  const dir = await realFs.mkdtemp(path.join(os.tmpdir(), 'radar-paper-atomic-'));
  const { storeModule, feeder } = await modules();
  const store = storeModule.createPaperDurableStore({
    dir, fs: failingFs, now: () => '2026-12-05T00:00:00.000Z',
  });
  await store.initialize();
  const start = 1_700_000_000_000;
  const engine = new feeder.PaperExecutionEngine(CONFIG);
  engine.evaluate(snapshot(start), market(100, start));
  const state = engine.getState();
  const position = state.openPositions[0];
  const taskId = 'atomic-paper-task-002';
  const intentRow = {
    idempotency_key: taskId + ':paper-cycle', intent_id: taskId, symbol: position.symbol,
    side: 'ENTRY_LONG', reference_price: 100, quantity: position.quantity,
    created_at: '2026-12-05T00:00:00.000Z', provenance_ref: 'issue-287', status: 'recorded',
  };
  const fill = {
    fill_id: taskId + ':paper-fill', intent_id: taskId, symbol: position.symbol,
    side: 'ENTRY_LONG', quantity: position.quantity, reference_price: 100,
    execution_price: position.entryPrice, fee_usd: position.entryFeeUsd,
    slippage_usd: position.entrySlippageUsd, realized_pnl_usd: 0,
    margin_usd: position.marginUsd, leverage: position.leverage, notional_usd: position.notionalUsd,
    position_id: position.id, timestamp: '2026-12-05T00:00:00.000Z', provenance_ref: 'issue-287',
  };
  failNextRename = true;
  await assert.rejects(() => store.commitCycle({ intent: intentRow, fill, state }),
    (error) => error.code === 'PAPER_STORE_WRITE_FAILED');
  assert.equal(await store.load(), null);
  assert.equal((await store.listIntents()).length, 0);
  assert.equal((await store.listFills()).length, 0);

  // A new process must also see no half-committed effects after the failed rename.
  const { storeModule } = await modules();
  const restarted = storeModule.createPaperDurableStore({
    dir, fs: fsAdapter(), now: () => '2026-12-05T00:01:00.000Z',
  });
  assert.equal(await restarted.load(), null);
  assert.equal((await restarted.listIntents()).length, 0);
  assert.equal((await restarted.listFills()).length, 0);
});
