'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const apmFx = require('./apm-fixtures.mjs');
const fx = require('./position-manager-fixtures.mjs');

const { PM_NOW } = fx;
const libPromise = import('../src/position-manager/index.mts');

async function setup() {
  const lib = await libPromise;
  const { db, state } = fx.createMemoryLedger();
  const manager = new lib.PaperPositionManager({
    db, prices: new lib.StaticPriceSource({ BTCUSDT: 100 }, () => PM_NOW), now: () => PM_NOW,
  });
  return { lib, db, state, manager };
}

test('PMB-01: an approved APM plan becomes a namespaced, three-rung ledger proposal', async () => {
  const { lib } = await setup();
  const plan = apmFx.plan();
  const proposal = lib.proposalFromApmPlan(plan, { strategy_id: 'ict-scalp' });
  assert.ok(proposal);
  assert.equal(proposal.proposal_id, 'apm:APM-1');
  assert.equal(proposal.reasons.length, 0);
  assert.equal(proposal.stop_loss_price, 90);
  assert.deepEqual([proposal.tp1_price, proposal.tp2_price, proposal.tp3_price], [130, 140, 150]);
  assert.equal(proposal.trailing_stop_enabled, false, 'APM policy trailing config must not become a ledger opt-in');
  assert.equal(proposal.provenance_ref, plan.provenance_ref);
});

test('PMB-02: malformed plans and missing strategy identity fail closed', async () => {
  const { lib } = await setup();
  const plan = apmFx.plan();
  const short = { ...plan, tp_ladder: plan.tp_ladder.slice(0, 2) };
  assert.equal(lib.proposalFromApmPlan(short, { strategy_id: 'ict-scalp' }), null);
  assert.equal(lib.proposalFromApmPlan(plan, { strategy_id: '' }), null);
  assert.equal(lib.proposalFromApmPlan({ ...plan, side: 'FLAT' }, { strategy_id: 'ict-scalp' }), null);
  assert.throws(() => lib.pmPlanId('bad id'), /PM_APM_PLAN_ID_INVALID/);
});

test('PMB-03: an APM TP leg writes one partial exit with its own fraction of original size', async () => {
  const { lib, db, state, manager } = await setup();
  const proposal = lib.proposalFromApmPlan(apmFx.plan(), { strategy_id: 'ict-scalp' });
  assert.equal((await manager.submitProposal(proposal)).status, 'opened');
  const position = await db.getPosition('apm:APM-1');
  const event = lib.exitFromApmLeg(position, 0, 130, lib.DEFAULT_PM_CONFIG, PM_NOW);
  assert.ok(event);
  assert.equal(event.stage, 'TP1');
  assert.equal(event.idempotency_key, 'apm:APM-1:TP1');
  assert.equal(event.reason, 'TP1_HIT_FROM_APM');
  // entry fill is 100.01 with fee/slippage; fraction is of ORIGINAL quantity (2 * 0.25).
  assert.ok(Math.abs(event.quantity - 0.5) < 1e-9);
  const fence = { key: 'radar-pm-cycle', worker: 'radar-pm-local', token: 1, expires_at_ms: PM_NOW + 60000 };
  assert.equal((await db.applyExits(position.plan_id, [event], fence)).status, 'applied');
  assert.equal(state.events.length, 1);
  assert.ok(Math.abs(state.account.realized_pnl_usd - event.net_pnl_usd) < 1e-8);
  assert.equal(lib.exitFromApmLeg(await db.getPosition('apm:APM-1'), 0, 130, lib.DEFAULT_PM_CONFIG, PM_NOW), null);
});

test('PMB-04: trailing stop stays disabled unless the strategy explicitly opts in', async () => {
  const { lib, db, manager } = await setup();
  const plan = apmFx.plan();
  const withoutOptIn = lib.proposalFromApmPlan(plan, { strategy_id: 'ict-scalp' });
  const withOptIn = lib.proposalFromApmPlan(plan, { strategy_id: 'ict-scalp', trailing_stop_enabled: true });
  assert.equal(withoutOptIn.trailing_stop_enabled, false);
  assert.equal(withOptIn.trailing_stop_enabled, true);
  assert.equal((await manager.submitProposal(withOptIn)).status, 'opened');
  const position = await db.getPosition('apm:APM-1');
  assert.equal(position.trailing_stop_enabled, true);
  assert.equal((await manager.recover()).length, 1);
});

test('PMB-05: protection states map to explicit dashboard reasons, never to OK', async () => {
  const { lib } = await setup();
  assert.equal(lib.apmStateReason('SAFE_MODE'), 'SAFE_MODE');
  assert.equal(lib.apmStateReason('RUNNER_ACTIVE'), 'TRAILING_ELIGIBLE');
  assert.equal(lib.apmStateReason('CLOSED_CONFIRMED'), 'CLOSED_CONFIRMED');
  assert.equal(lib.apmStateReason('SOMETHING_NEW'), 'UNKNOWN_APM_STATE');
});
