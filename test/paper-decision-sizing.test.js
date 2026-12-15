'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('paper sizing charges round-trip fees and slippage against stop-risk budget', async () => {
  const [{ sizeAcceptedDecision }, { PAPER_MVP_CONFIG }] = await Promise.all([
    import('../src/paper/decision-sizing.mts'),
    import('../src/paper/mvp-config.mts'),
  ]);
  const decision = {
    decision_status: 'ACCEPTED',
    reason_codes: [],
    ict_bias: 'BULLISH',
    trade_plan: {
      reference_entry: 100,
      stop_loss: 90.05,
      tp1: 105,
      tp2: 110,
      tp3: 115,
    },
  };
  const withCosts = sizeAcceptedDecision(decision, PAPER_MVP_CONFIG);
  const noCosts = sizeAcceptedDecision(decision, {
    ...PAPER_MVP_CONFIG,
    fee_bps_per_side: 0,
    slippage_bps_per_side: 0,
  });
  assert.equal(withCosts.ok, true);
  assert.equal(noCosts.ok, true);
  assert.ok(withCosts.decision.risk_budget.size_fraction < noCosts.decision.risk_budget.size_fraction);
  assert.ok(withCosts.decision.trade_plan.estimated_round_trip_cost_pct > 0);
  assert.ok(withCosts.decision.trade_plan.stop_loss_pct > withCosts.decision.trade_plan.gross_stop_loss_pct);
});
