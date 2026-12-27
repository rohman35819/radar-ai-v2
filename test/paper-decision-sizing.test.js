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

test('paper sizing validates tick/step/min-notional filters without weakening risk', async () => {
  const [{ sizeAcceptedDecision }, { PAPER_MVP_CONFIG }] = await Promise.all([
    import('../src/paper/decision-sizing.mts'),
    import('../src/paper/mvp-config.mts'),
  ]);
  const decision = (tp3) => ({
    decision_status: 'ACCEPTED',
    reason_codes: [],
    ict_bias: 'BULLISH',
    trade_plan: { reference_entry: 100, stop_loss: 90, tp1: 105, tp2: 110, tp3 },
  });
  const filters = { tick_size: 0.1, step_size: 0.01, min_quantity: 0.1, min_notional: 5 };
  const ok = sizeAcceptedDecision(decision(115), PAPER_MVP_CONFIG, { current_exposure: 0, filters });
  assert.equal(ok.ok, true);
  assert.equal(ok.decision.trade_plan.applied_filters.tick_size, 0.1);
  assert.ok(Math.abs(ok.decision.trade_plan.quantity / 0.01 - Math.round(ok.decision.trade_plan.quantity / 0.01)) < 1e-7);
  assert.ok(ok.decision.trade_plan.quantity * 100 <= ok.decision.trade_plan.notional_usd + 1e-6);

  const offTick = sizeAcceptedDecision(decision(115.03), PAPER_MVP_CONFIG, { current_exposure: 0, filters });
  assert.equal(offTick.ok, false);
  assert.ok(offTick.reasons.includes('PRICE_TICK_ALIGNMENT'));

  const bigStep = sizeAcceptedDecision(decision(115), PAPER_MVP_CONFIG, { current_exposure: 0, filters: { ...filters, step_size: 1000 } });
  assert.equal(bigStep.ok, false);
  assert.ok(bigStep.reasons.includes('QUANTITY_BELOW_STEP'));

  const minQty = sizeAcceptedDecision(decision(115), PAPER_MVP_CONFIG, { current_exposure: 0, filters: { ...filters, min_quantity: 1e9 } });
  assert.equal(minQty.ok, false);
  assert.ok(minQty.reasons.includes('QUANTITY_BELOW_MIN'));

  const minNotional = sizeAcceptedDecision(decision(115), PAPER_MVP_CONFIG, { current_exposure: 0, filters: { ...filters, min_notional: 1e9 } });
  assert.equal(minNotional.ok, false);
  assert.ok(minNotional.reasons.includes('NOTIONAL_BELOW_MIN'));

  const badFilters = sizeAcceptedDecision(decision(115), PAPER_MVP_CONFIG, { current_exposure: 0, filters: { ...filters, tick_size: 0 } });
  assert.equal(badFilters.ok, false);
  assert.ok(badFilters.reasons.includes('SYMBOL_FILTERS_INVALID'));
});
