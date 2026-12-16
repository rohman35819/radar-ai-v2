'use strict';

/**
 * Regression, integration, idempotency and restart-recovery tests for the
 * paper-only MVP. No exchange client, credentials or live-order path exists.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const realFs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const NOW = 1_800_000_000_000;

async function modules() {
  const [config, staged, accounting, source, reconcile] = await Promise.all([
    import('../src/paper/mvp-config.mts'),
    import('../src/paper/staged-exit.mts'),
    import('../src/paper/accounting.mts'),
    import('../src/paper/proposal-source.mts'),
    import('../src/paper/staged-reconcile.mts'),
  ]);
  return { config, staged, accounting, source, reconcile };
}

async function tempDir() {
  return realFs.mkdtemp(path.join(os.tmpdir(), 'paper-mvp-'));
}

async function newLedger(_modules, dir, now = () => new Date(NOW).toISOString()) {
  const { config, staged } = await modules();
  return staged.createStagedExitLedger({
    dir, config: config.PAPER_MVP_CONFIG, now,
    fs: {
      readFile: (p) => realFs.readFile(p, 'utf8'),
      writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
      rename: (p, t) => realFs.rename(p, t),
      mkdir: (p) => realFs.mkdir(p, { recursive: true }),
    },
  });
}

function longPlan(overrides = {}) {
  return {
    id: 'mvp-test-plan', symbol: 'BTCUSDT', side: 'LONG', entry_price: 100,
    entry_quantity: 10, entry_fee_usd: 0.4, notional_usd: 1000,
    stop_loss_price: 98, tp1_price: 102, tp2_price: 104, tp3_price: 106,
    opened_at: new Date(NOW).toISOString(), provenance_ref: 'paper-mvp-test',
    ...overrides,
  };
}

test('security: unsafe flags and balances are rejected before any simulation', async () => {
  const { config } = await modules();
  assert.deepEqual(config.validatePaperMvpConfig(config.PAPER_MVP_CONFIG), []);
  const unsafe = [
    ['execute_trade', true, 'EXECUTE_TRADE_MUST_BE_FALSE'],
    ['withdraw', true, 'WITHDRAW_MUST_BE_FALSE'],
    ['live_trading', true, 'LIVE_TRADING_MUST_BE_FALSE'],
    ['paper_only', false, 'PAPER_ONLY_MUST_BE_TRUE'],
    ['autonomy_stage', 2, 'AUTONOMY_STAGE_MUST_BE_1'],
    ['daily_budget_usd', 100, 'DAILY_BUDGET_MUST_BE_ZERO'],
  ];
  for (const [key, value, expected] of unsafe) {
    const errors = config.validatePaperMvpConfig({ ...config.PAPER_MVP_CONFIG, [key]: value });
    assert.ok(errors.includes(expected), `${key} should be rejected with ${expected}`);
    assert.throws(() => config.requirePaperMvpConfig({ ...config.PAPER_MVP_CONFIG, [key]: value }),
      /PAPER_MVP_UNSAFE_CONFIG/);
  }
  assert.ok(config.validatePaperMvpConfig({ ...config.PAPER_MVP_CONFIG, starting_equity_usd: 0 })
    .includes('VIRTUAL_BALANCE_INVALID'));
});

test('validation: SL/TP ladder, risk and notional caps fail closed', async () => {
  const { config, staged } = await modules();
  const good = staged.validateProposalLevels({
    symbol: 'BTCUSDT', side: 'LONG', reference_price: 100,
    stop_loss_price: 98, tp1_price: 102, tp2_price: 104, tp3_price: 106,
    quantity: 10, notional_usd: 1000, provenance_ref: 'paper-mvp-test',
  }, config.PAPER_MVP_CONFIG);
  assert.equal(good.ok, true);
  const badOrder = staged.validateProposalLevels({
    symbol: 'BTCUSDT', side: 'LONG', reference_price: 100,
    stop_loss_price: 101, tp1_price: 102, tp2_price: 104, tp3_price: 106,
    quantity: 10, notional_usd: 1000, provenance_ref: 'paper-mvp-test',
  }, config.PAPER_MVP_CONFIG);
  assert.equal(badOrder.ok, false);
  assert.ok(badOrder.reasons.includes('SL_TP_ORDER_INVALID'));
  const overCap = staged.validateProposalLevels({
    symbol: 'BTCUSDT', side: 'LONG', reference_price: 100,
    stop_loss_price: 98, tp1_price: 102, tp2_price: 104, tp3_price: 106,
    quantity: 100, notional_usd: 10000, provenance_ref: 'paper-mvp-test',
  }, config.PAPER_MVP_CONFIG);
  assert.equal(overCap.ok, false);
  assert.ok(overCap.reasons.includes('NOTIONAL_CAP_EXCEEDED'));
  const short = staged.validateProposalLevels({
    symbol: 'ETHUSDT', side: 'SHORT', reference_price: 100,
    stop_loss_price: 102, tp1_price: 98, tp2_price: 96, tp3_price: 94,
    quantity: 10, notional_usd: 1000, provenance_ref: 'paper-mvp-test',
  }, config.PAPER_MVP_CONFIG);
  assert.equal(short.ok, true);
});

test('partial TP1/TP2/TP3 closes with fee, slippage and virtual PnL', async () => {
  const dir = await tempDir();
  const ledger = await newLedger(await modules(), dir);
  const opened = await ledger.open(longPlan());
  assert.equal(opened.duplicate, false);
  const events = [];
  for (const mark of [101, 102.1, 103.5, 104.1, 105.5, 106.1]) {
    events.push(...await ledger.applyMark(mark, NOW + events.length * 1000));
  }
  assert.deepEqual(events.map((e) => e.stage), ['TP1', 'TP2', 'TP3']);
  assert.equal(ledger.getState().status, 'CLOSED_TP');
  assert.equal(ledger.getState().remaining_quantity, 0);
  for (const event of events) {
    assert.ok(event.fee_usd > 0 && event.slippage_usd > 0);
    assert.ok(event.execution_price < event.mark_price, 'LONG exit should fill with adverse slippage');
    assert.ok(Number.isFinite(event.gross_pnl_usd) && Number.isFinite(event.net_pnl_usd));
  }
  assert.ok(events.at(-1).net_pnl_usd > events[0].net_pnl_usd);
});

test('stop loss closes the remaining position with a negative net PnL', async () => {
  const dir = await tempDir();
  const ledger = await newLedger(await modules(), dir);
  await ledger.open(longPlan());
  const events = await ledger.applyMark(98, NOW);
  assert.deepEqual(events.map((e) => e.stage), ['SL']);
  assert.equal(ledger.getState().status, 'CLOSED_SL');
  assert.ok(events[0].net_pnl_usd < 0);
  assert.ok(events[0].execution_price < 98, 'stop loss fills below the mark for LONG');
});

test('idempotency: replaying the same mark never creates a second fill', async () => {
  const dir = await tempDir();
  const ledger = await newLedger(await modules(), dir);
  await ledger.open(longPlan());
  const first = await ledger.applyMark(102.1, NOW);
  const replay = await ledger.applyMark(102.1, NOW);
  assert.equal(first.length, 1);
  assert.equal(replay.length, 0);
  assert.equal(ledger.getEvents().length, 1);
  assert.equal((await ledger.open(longPlan())).duplicate, true);
});

test('restart recovery: a fresh ledger resumes the same plan without new fills', async () => {
  const dir = await tempDir();
  const first = await newLedger(await modules(), dir);
  await first.open(longPlan());
  await first.applyMark(102.1, NOW);
  const restarted = await newLedger(await modules(), dir);
  const state = await restarted.recover();
  assert.equal(state.plan.id, 'mvp-test-plan');
  assert.equal(state.closed_stages.join(','), 'TP1');
  const next = await restarted.applyMark(104.1, NOW + 1000);
  assert.deepEqual(next.map((e) => e.stage), ['TP2']);
  assert.equal(restarted.getEvents().length, 2);
});

function engineStateForStaged() {
  return {
    status: 'SIGNAL_CONFIRMED',
    equityUsd: 9999.000099988,
    realisedPnlUsd: 0,
    openPositions: [{
      id: 'engine-position-1', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
      entryPrice: 100.01, marginUsd: 333.3333333333333, notionalUsd: 1000,
      quantity: 9.99900009999, takeProfitPrice: 150.015, stopLossPrice: 50.005,
      openedAt: NOW, score: 0.9, kellyFraction: 0.05, marginMode: 'ISOLATED',
      leverage: 3, referenceEntryPrice: 100, entryFeeUsd: 0.4, entrySlippageUsd: 0.09999,
    }],
    log: [],
    equityCurve: [],
    lastEvaluatedAt: NOW,
    paperOnly: true,
    liveTrading: false,
  };
}

test('staged reconciliation persists closed equity and trades instead of a stale open position', async () => {
  const { staged, reconcile } = await modules();
  const plan = longPlan({ id: 'reconcile-plan', entry_price: 100.01, entry_quantity: 9.99900009999 });
  const fx = {
    readFile: (p) => realFs.readFile(p, 'utf8'),
    writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
    rename: (p, t) => realFs.rename(p, t),
    mkdir: (p) => realFs.mkdir(p, { recursive: true }),
  };
  const dir = await tempDir();
  const ledger = staged.createStagedExitLedger({ dir, config: (await modules()).config.PAPER_MVP_CONFIG, fs: fx });
  await ledger.open(plan);
  const events = [];
  for (const mark of [102.1, 104.1, 106.1]) events.push(...await ledger.applyMark(mark, NOW + events.length * 1000));
  assert.equal(events.length, 3);

  const next = reconcile.reconcileStagedPaperState({
    state: engineStateForStaged(), staged: ledger.getState(), events,
    equityUsd: 10041.974304287913, realisedPnlUsd: 41.974304287914116, lastEvaluatedAt: NOW + 5000,
  });

  assert.equal(next.openPositions.length, 0, 'a fully closed ladder must not leave a virtual open position');
  assert.equal(next.equityUsd, 10041.974304287913);
  assert.equal(next.realisedPnlUsd, 41.974304287914116);
  assert.equal(next.status, 'SCANNING');
  assert.equal(next.log.length, 3);
  assert.deepEqual(next.log.map((entry) => entry.reason), ['TAKE_PROFIT', 'TAKE_PROFIT', 'TAKE_PROFIT']);
  assert.equal(next.equityCurve.at(-1).equity, next.equityUsd);
  assert.equal(next.paperOnly, true);
  assert.equal(next.liveTrading, false);
});

test('staged reconciliation keeps a partial position with reduced quantity', async () => {
  const { staged, reconcile, config } = await modules();
  const plan = longPlan({ id: 'reconcile-partial', entry_price: 100.01, entry_quantity: 9.99900009999 });
  const fx = {
    readFile: (p) => realFs.readFile(p, 'utf8'),
    writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
    rename: (p, t) => realFs.rename(p, t),
    mkdir: (p) => realFs.mkdir(p, { recursive: true }),
  };
  const dir = await tempDir();
  const ledger = staged.createStagedExitLedger({ dir, config: config.PAPER_MVP_CONFIG, fs: fx });
  await ledger.open(plan);
  const events = await ledger.applyMark(102.1, NOW);
  assert.equal(events.length, 1);

  const next = reconcile.reconcileStagedPaperState({
    state: engineStateForStaged(), staged: ledger.getState(), events,
    equityUsd: 10005, realisedPnlUsd: 5.99625063, lastEvaluatedAt: NOW + 1000,
  });
  assert.equal(next.openPositions.length, 1);
  assert.ok(next.openPositions[0].quantity < engineStateForStaged().openPositions[0].quantity);
  assert.equal(next.log.length, 1);
});

test('staged reconciliation fails closed when the position cannot be matched', async () => {
  const { staged, reconcile, config } = await modules();
  const plan = longPlan({ id: 'reconcile-missing', symbol: 'ETHUSDT' });
  const fx = {
    readFile: (p) => realFs.readFile(p, 'utf8'),
    writeFile: (p, d) => realFs.writeFile(p, d, 'utf8'),
    rename: (p, t) => realFs.rename(p, t),
    mkdir: (p) => realFs.mkdir(p, { recursive: true }),
  };
  const dir = await tempDir();
  const ledger = staged.createStagedExitLedger({ dir, config: config.PAPER_MVP_CONFIG, fs: fx });
  await ledger.open(plan);
  const events = await ledger.applyMark(102.1, NOW);
  assert.throws(() => reconcile.reconcileStagedPaperState({
    state: engineStateForStaged(), staged: ledger.getState(), events,
    equityUsd: 10005, realisedPnlUsd: 5.99, lastEvaluatedAt: NOW + 1000,
  }), /STAGED_POSITION_NOT_UNIQUE/);
});

test('integration: runnable drill produces a balanced ledger and virtual balance only', () => {
  const dir = path.join(os.tmpdir(), `paper-mvp-cli-${Date.now()}`);
  const script = path.join(ROOT, 'scripts', 'paper-mvp.mjs');
  const run = spawnSync(process.execPath, ['--no-warnings', script, '--mode=drill', '--variant=tp', `--dir=${dir}`],
    { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(require('node:fs').readFileSync(path.join(dir, 'run-report.json'), 'utf8'));
  assert.equal(report.status, 'COMPLETED');
  assert.equal(report.real_signal, false);
  assert.equal(report.source_type, 'TECHNICAL_DRILL_FIXTURE');
  assert.deepEqual(report.staged_events.map((e) => e.stage), ['TP1', 'TP2', 'TP3']);
  assert.equal(report.reconciliation.balanced, true);
  assert.equal(report.ledger.open_positions.length, 0);
  assert.ok(report.ledger.equity_usd > report.config.starting_equity_usd);
  assert.equal(report.safety.execute_trade, false);
  assert.equal(report.safety.withdraw, false);
  assert.equal(report.safety.live_trading, false);
  assert.equal(report.safety.autonomy_stage, 1);
  assert.equal(report.safety.daily_budget_usd, 0);
  assert.equal(report.safety.exchange_orders_submitted, 0);
  assert.equal(report.safety.testnet_orders_submitted, 0);
});

test('ICT→Quant proposal adapter: only ACCEPTED decisions with valid plans pass', async () => {
  const { source, config, staged } = await modules();
  const decision = {
    decision_status: 'ACCEPTED', reason_codes: [], ict_bias: 'BEARISH', symbol: 'ETHUSDT',
    timeframe: 'H1', ict_closed_candle_at: new Date(Date.now() - 60_000).toISOString(),
    idempotency_key: 'ict-quant-decision-1',
    quant_result: { safety: { orders_created: false, live_trading: false, withdrawal: false },
      snapshot: { composite_alpha_score: -0.8 } },
    trade_plan: { side: 'SHORT', reference_entry: 100, stop_loss: 102,
      tp1: 98, tp2: 96, tp3: 94, quantity: 10, notional_usd: 1000 },
  };
  const accepted = source.normaliseProposalFile(decision);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.proposal.source_type, 'ICT_QUANT_ACCEPTED_DECISION');
  assert.equal(accepted.proposal.side, 'SHORT');
  assert.equal(accepted.proposal.provenance_ref, 'ict-quant-decision-1');
  const checked = staged.validateProposalLevels(accepted.proposal, config.PAPER_MVP_CONFIG);
  assert.equal(checked.ok, true);
  const rejected = source.normaliseProposalFile({ ...decision, decision_status: 'REJECTED',
    reason_codes: ['ICT_SIGNAL_NOT_READY'] });
  assert.equal(rejected.ok, false);
  assert.ok(rejected.reasons.includes('ICT_QUANT_DECISION_NOT_ACCEPTED'));
  const badSafety = source.normaliseProposalFile({ ...decision,
    quant_result: { ...decision.quant_result, safety: { orders_created: true, live_trading: false, withdrawal: false } } });
  assert.equal(badSafety.ok, false);
  const badGeometry = source.normaliseProposalFile({ ...decision,
    trade_plan: { ...decision.trade_plan, tp1: 104 } });
  assert.equal(badGeometry.ok, false);
  assert.ok(badGeometry.reasons.includes('TRADE_PLAN_GEOMETRY_INVALID'));
});

test('regression: an invalid proposal never opens a virtual order', async () => {
  const dir = await tempDir();
  const { config, staged } = await modules();
  const invalid = staged.validateProposalLevels({
    symbol: 'BTCUSDT', side: 'LONG', reference_price: 100,
    stop_loss_price: 101, tp1_price: 102, tp2_price: 104, tp3_price: 106,
    quantity: 10, notional_usd: 1000, provenance_ref: 'paper-mvp-test',
  }, config.PAPER_MVP_CONFIG);
  assert.equal(invalid.ok, false);
  const files = await realFs.readdir(dir);
  assert.equal(files.length, 0, 'rejected proposal must not create any ledger file');
});


test('ICT→Quant adapter rejects missing provenance, safety, score and contradictory direction', async () => {
  const { source } = await modules();
  const decision = {
    decision_status: 'ACCEPTED', reason_codes: [], ict_bias: 'BEARISH', symbol: 'ETHUSDT',
    timeframe: 'H1', ict_closed_candle_at: new Date(Date.now() - 60_000).toISOString(),
    idempotency_key: 'ict-quant-strict-1',
    quant_result: { safety: { orders_created: false, live_trading: false, withdrawal: false },
      snapshot: { composite_alpha_score: -0.8 } },
    trade_plan: { side: 'SHORT', reference_entry: 100, stop_loss: 102,
      tp1: 98, tp2: 96, tp3: 94, quantity: 10, notional_usd: 1000 },
  };
  assert.equal(source.normaliseProposalFile(decision).ok, true);
  assert.ok(source.normaliseProposalFile({ ...decision, reason_codes: undefined }).reasons
    .includes('ICT_QUANT_REASON_CODES_MISSING_OR_NONEMPTY'));
  assert.ok(source.normaliseProposalFile({ ...decision, quant_result: { snapshot: { composite_alpha_score: -0.8 } } }).reasons
    .includes('QUANT_SAFETY_CONTRACT_MISSING_OR_INVALID'));
  assert.ok(source.normaliseProposalFile({ ...decision, quant_result: { ...decision.quant_result, snapshot: {} } }).reasons
    .includes('QUANT_COMPOSITE_SCORE_INVALID'));
  assert.ok(source.normaliseProposalFile({ ...decision, trade_plan: { ...decision.trade_plan, side: 'LONG' } }).reasons
    .includes('TRADE_PLAN_DIRECTION_MISMATCH'));
  assert.ok(source.normaliseProposalFile({ ...decision, idempotency_key: undefined }).reasons
    .includes('ICT_DECISION_IDEMPOTENCY_KEY_MISSING'));
  assert.ok(source.normaliseProposalFile({ ...decision, ict_closed_candle_at: new Date(Date.now() + 60_000).toISOString() }).reasons
    .includes('ICT_CLOSED_CANDLE_TIMESTAMP_INVALID'));
});


test('validation: external proposal risk budget includes round-trip fees and slippage', async () => {
  const { config, staged } = await modules();
  const result = staged.validateProposalLevels({
    symbol: 'BTCUSDT', side: 'LONG', reference_price: 100,
    stop_loss_price: 90.0001, tp1_price: 105, tp2_price: 110, tp3_price: 115,
    quantity: 10, notional_usd: 1000, provenance_ref: 'paper-cost-risk-test',
  }, config.PAPER_MVP_CONFIG);
  assert.equal(result.ok, false);
  assert.ok(result.reasons.includes('RISK_LIMIT_EXCEEDED'));
});
