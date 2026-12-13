'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./position-manager-fixtures.mjs');

const { PM_NOW } = fx;
const libPromise = import('../src/position-manager/index.mts');

async function setup(options = {}) {
  const lib = await libPromise;
  const { db, state } = fx.createMemoryLedger(options);
  const prices = {
    value: options.price ?? 100,
    seen: 0,
    async price(symbol) {
      this.seen += 1;
      return { symbol, price: this.value, observed_at_ms: options.tickMs ?? PM_NOW, source: 'fixture-public' };
    },
  };
  const manager = new lib.PaperPositionManager({
    db, prices, now: () => options.nowMs ?? PM_NOW,
    config: { ...lib.DEFAULT_PM_CONFIG, ...(options.config ?? {}) },
  });
  return { lib, db, state, manager, prices };
}

async function open(env, options = {}) {
  const record = fx.proposal(options);
  const result = await env.manager.submitProposal(record);
  assert.equal(result.status, 'opened', JSON.stringify(result.reasons));
  return env.db.getPosition(record.proposal_id);
}

const sumEvents = (state) => state.events.reduce((total, e) => total + e.net_pnl_usd, 0);

test('PM-01: accepted proposal opens a virtual position and reserves virtual cash only', async () => {
  const env = await setup();
  const position = await open(env);
  assert.equal(position.plan_id, 'PM-1');
  assert.equal(position.status, 'OPEN');
  assert.equal(position.side, 'LONG');
  assert.ok(env.state.account.cash_usd < 10000);
  assert.equal(env.state.account.realized_pnl_usd, 0);
  assert.equal(env.state.account.paper_only, true);
  assert.equal(env.state.account.live_trading, false);
  assert.equal(env.state.proposals.get('PM-1').decision, 'ACCEPTED');
});

test('PM-02: rejected proposal is durably recorded with its reason and never opens a position', async () => {
  const env = await setup();
  const record = fx.proposal({ proposal_id: 'PM-REJ', decision: 'REJECTED', reasons: ['NO_VALIDATED_SIGNAL'] });
  const result = await env.manager.submitProposal(record);
  assert.equal(result.status, 'recorded');
  assert.deepEqual(result.reasons, ['NO_VALIDATED_SIGNAL']);
  assert.equal(env.state.proposals.get('PM-REJ').decision, 'REJECTED');
  assert.equal((await env.db.listOpenPositions()).length, 0);
  assert.equal(env.state.account.cash_usd, 10000);
});

test('PM-03: TP1 partial exit books one event and reduces remaining quantity and cash consistently', async () => {
  const env = await setup();
  const position = await open(env);
  env.prices.value = 103;
  const report = await env.manager.cycle();
  assert.ok(report.ok);
  assert.equal(env.state.events.length, 1);
  assert.equal(env.state.events[0].stage, 'TP1');
  assert.equal(env.state.events[0].reason, 'TP1_HIT');
  const updated = await env.db.getPosition(position.plan_id);
  assert.ok(Math.abs(updated.remaining_quantity - 0.75) < 1e-9);
  assert.deepEqual(updated.closed_stages, ['TP1']);
  assert.ok(Math.abs(env.state.account.realized_pnl_usd - env.state.events[0].net_pnl_usd) < 1e-8);
});

test('PM-04: replayed partial exit is idempotent — no second event or balance change', async () => {
  const env = await setup();
  const position = await open(env);
  const event = fx.exitEvent(position, 'TP1', 103, 0.25);
  const first = await env.db.applyExits(position.plan_id, [event], { key: 'radar-pm-cycle', worker: 'radar-pm-local', token: 1, expires_at_ms: PM_NOW + 60000 });
  assert.equal(first.status, 'applied');
  const cash = env.state.account.cash_usd;
  const realized = env.state.account.realized_pnl_usd;
  const replay = await env.db.applyExits(position.plan_id, [event], { key: 'radar-pm-cycle', worker: 'radar-pm-local', token: 1, expires_at_ms: PM_NOW + 60000 });
  assert.equal(replay.status, 'duplicate');
  assert.deepEqual(replay.duplicates, ['PM-1:TP1']);
  assert.equal(env.state.events.length, 1);
  assert.equal(env.state.account.cash_usd, cash);
  assert.equal(env.state.account.realized_pnl_usd, realized);
});

test('PM-05: staged TP2 then SL closes the runner as STOPPED with ledger-consistent PnL', async () => {
  const env = await setup();
  const position = await open(env);
  env.prices.value = 106;
  await env.manager.cycle(); // TP1 + TP2 at once
  assert.deepEqual((await env.db.getPosition('PM-1')).closed_stages, ['TP1', 'TP2']);
  env.manager.recover();
  env.prices.value = 96;
  const report = await env.manager.cycle();
  assert.ok(report.ok);
  const stopped = await env.db.getPosition('PM-1');
  assert.equal(stopped.status, 'CLOSED_SL');
  assert.equal(stopped.remaining_quantity, 0);
  assert.deepEqual(stopped.closed_stages, ['TP1', 'TP2', 'SL']);
  assert.equal(env.state.events.at(-1).reason, 'STOP_LOSS_HIT');
  assert.ok(Math.abs(env.state.account.realized_pnl_usd - sumEvents(env.state)) < 1e-6);
  assert.equal((await env.db.listOpenPositions()).length, 0);
});

test('PM-06: a fresh position stopped at SL records a full exit and a permanent reason', async () => {
  const env = await setup();
  await open(env);
  env.prices.value = 96.5;
  await env.manager.cycle();
  const stopped = await env.db.getPosition('PM-1');
  assert.equal(stopped.status, 'CLOSED_SL');
  assert.equal(env.state.events.length, 1);
  assert.equal(env.state.events[0].stage, 'SL');
  assert.equal(env.state.events[0].reason, 'STOP_LOSS_HIT');
  assert.ok(env.state.events[0].net_pnl_usd < 0);
});

test('PM-07: trailing stop is never emitted when the strategy did not opt in', async () => {
  const env = await setup();
  await open(env, { tp1_price: 110, tp2_price: 115, tp3_price: 120 });
  env.prices.value = 104;
  const report = await env.manager.cycle();
  assert.ok(report.ok);
  assert.equal(env.state.events.length, 0);
  const position = await env.db.getPosition('PM-1');
  assert.equal(position.trailing_stop_price, position.stop_loss_price);
  const update = await env.db.setTrailingStop('PM-1', 102, { key: 'radar-pm-cycle', worker: 'radar-pm-local', token: 1, expires_at_ms: PM_NOW + 60000 });
  assert.equal(update.status, 'rejected');
  assert.equal(update.reason, 'PM_TRAILING_DISABLED');
});

test('PM-08: opted-in trailing stop ratchets monotonically and cannot move backwards', async () => {
  const env = await setup();
  await open(env, { proposal_id: 'PM-TRAIL', trailing_stop_enabled: true, tp1_price: 110, tp2_price: 115, tp3_price: 120 });
  env.prices.value = 104;
  await env.manager.cycle();
  const updated = await env.db.getPosition('PM-TRAIL');
  assert.ok(updated.trailing_stop_price > updated.stop_loss_price);
  const fence = { key: 'radar-pm-cycle', worker: 'radar-pm-local', token: 1, expires_at_ms: PM_NOW + 60000 };
  assert.equal((await env.db.setTrailingStop('PM-TRAIL', 100, fence)).status, 'unchanged');
  assert.equal((await env.db.setTrailingStop('PM-TRAIL', 103, fence)).status, 'updated');
  assert.equal((await env.db.getPosition('PM-TRAIL')).trailing_stop_price, 103);
});

test('PM-09: restart recovery re-reads open positions from the database, not RAM', async () => {
  const env = await setup();
  await open(env);
  env.prices.value = 96;
  await env.manager.cycle();
  assert.equal((await env.db.listOpenPositions()).length, 0);
  // New process, new manager, same durable state.
  const restarted = await setup({ state: env.state, price: 103 });
  const recovered = await restarted.manager.recover();
  assert.equal(recovered.length, 0, 'a closed position must not be reprocessed after restart');
  await open(restarted, { proposal_id: 'PM-NEW' });
  const report = await restarted.manager.cycle();
  assert.equal(restarted.state.events.length, 2, 'one historical SL + one new TP1 event');
  assert.equal(restarted.state.events.at(-1).plan_id, 'PM-NEW');
  assert.equal(report.processed.length, 1);
});

test('PM-10: fencing token prevents a rival worker and stale writes', async () => {
  const env = await setup();
  const fence = await env.db.claim('radar-pm-cycle', 'owner', 60, PM_NOW);
  assert.ok(fence && fence.token >= 1);
  assert.equal(await env.db.claim('radar-pm-cycle', 'rival', 60, PM_NOW), null);
  const stale = { ...fence, worker: 'rival' };
  const result = await env.db.applyExits('PM-1', [], stale);
  assert.equal(result.status, 'rejected');
  assert.equal(result.rejected[0].reason, 'PM_FENCE_INVALID');
  assert.ok(env.state.rejections.some((r) => r.reason === 'PM_FENCE_INVALID'));
  assert.equal(await env.db.release(fence), true);
  assert.ok(await env.db.claim('radar-pm-cycle', 'rival', 60, PM_NOW));
});

test('PM-11: a single live/permission flag fails the cycle closed before any price call', async () => {
  const env = await setup();
  await open(env);
  env.state.account.live_trading = true;
  const before = env.prices.seen;
  const report = await env.manager.cycle();
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes('PAPER_SAFETY_VIOLATION'));
  assert.equal(env.prices.seen, before);
  assert.equal(env.state.events.length, 0);
});

test('PM-12: dashboard exposes entry/mark prices, SL/TP, progress, PnL and virtual balance', async () => {
  const env = await setup();
  await open(env);
  env.prices.value = 103;
  await env.manager.cycle();
  const snapshot = await env.manager.snapshot({ BTCUSDT: 103 });
  assert.equal(snapshot.account.paper_only, true);
  assert.ok(snapshot.account.cash_usd > 0 && snapshot.account.cash_usd < 10000);
  assert.equal(snapshot.positions.length, 1);
  const row = snapshot.positions[0];
  assert.equal(row.entry_price > 0, true);
  assert.equal(row.mark_price, 103);
  assert.equal(row.stop_loss_price, 97);
  assert.deepEqual([row.tp1_price, row.tp2_price, row.tp3_price], [103, 106, 109]);
  assert.equal(row.progress_pct.length, 3);
  assert.ok(row.progress_pct[0] > 0 && row.progress_pct[0] <= 100);
  assert.ok(Math.abs(row.realized_pnl_usd - sumEvents(env.state)) < 1e-8);
  assert.ok(Number.isFinite(row.unrealized_pnl_usd));
  assert.ok(Number.isFinite(snapshot.equity_usd));
  assert.equal(snapshot.events.length >= 1, true);
});

test('PM-13: stale public price ticks are rejected without touching the ledger', async () => {
  const env = await setup({ nowMs: PM_NOW + 200000, tickMs: PM_NOW, price: 96 });
  await open(env);
  const report = await env.manager.cycle();
  assert.ok(report.reasons.includes('TICK_STALE'));
  assert.equal(env.state.events.length, 0);
  assert.equal((await env.db.getPosition('PM-1')).status, 'OPEN');
});

test('PM-14: one position is processed at most once per cycle', async () => {
  const env = await setup();
  await open(env);
  env.prices.value = 103; // partial exit only: the position stays OPEN
  const first = await env.manager.cycle();
  const second = await env.manager.cycle();
  assert.equal(first.processed.length, 1);
  assert.ok(second.reasons.includes('ALREADY_PROCESSED'));
  assert.equal(env.state.events.length, 1);
});

test('PM-15: stop() releases the lease and blocks further cycles', async () => {
  const env = await setup();
  await open(env);
  await env.manager.stop();
  assert.equal(env.state.leases.size, 0);
  const report = await env.manager.cycle();
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes('MANAGER_STOPPED'));
});

test('PM-16: over-limit proposals are rejected before any virtual balance moves', async () => {
  const env = await setup();
  const oversized = fx.proposal({ proposal_id: 'PM-BIG', quantity: 20, notional_usd: 2000 });
  const result = await env.manager.submitProposal(oversized);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reasons.includes('NOTIONAL_CAP_EXCEEDED') || result.reasons.includes('RISK_LIMIT_EXCEEDED'));
  assert.equal(env.state.account.cash_usd, 10000);
  assert.equal((await env.db.listOpenPositions()).length, 0);
});
