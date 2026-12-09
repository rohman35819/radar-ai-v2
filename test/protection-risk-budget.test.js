'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const base = () => ({
  side: 'LONG', equity: 10000, risk_fraction: 0.01, max_daily_loss: 300,
  realized_daily_loss: 20, open_risk: 30, max_exposure_fraction: 0.5,
  open_exposure: 1000, entry_price: 100, stop_loss: 95,
  take_profit_1: 105, take_profit_2: 110, take_profit_3: 115,
  fee_bps_per_side: 4, expected_slippage_bps_per_side: 3,
  max_slippage_bps_per_side: 10, spread_bps: 2, max_spread_bps: 8,
  quote_volume_24h: 1000000, max_volume_participation: 0.001,
  quantity_step: 0.001, price_tick: 0.1, min_quantity: 0.001, min_notional: 5,
  observed_at: '2026-12-10T00:00:00.000Z', now_ms: Date.parse('2026-12-10T00:00:10.000Z'),
  max_data_age_ms: 60000,
});

test('Risk budget sizes from equity and stop distance including round-trip costs', async () => {
  const { evaluateEntryRisk } = await import('../src/protection/risk-budget.mts');
  const result = evaluateEntryRisk(base());
  assert.equal(result.ok, true, result.reasons.join(','));
  assert.ok(result.quantity > 0);
  assert.ok(result.estimated_stop_loss <= result.risk_budget);
  assert.ok(result.estimated_round_trip_cost > 0);
});

test('Risk gate requires a stop and all three directionally ordered targets', async () => {
  const { evaluateEntryRisk } = await import('../src/protection/risk-budget.mts');
  for (const patch of [{ stop_loss: null }, { take_profit_2: undefined }, { take_profit_3: 104 }]) {
    const result = evaluateEntryRisk({ ...base(), ...patch });
    assert.equal(result.ok, false);
    assert.equal(result.quantity, null);
  }
});

test('Risk gate handles SHORT protection ladder in descending price order', async () => {
  const { evaluateEntryRisk } = await import('../src/protection/risk-budget.mts');
  const result = evaluateEntryRisk({ ...base(), side: 'SHORT', stop_loss: 105,
    take_profit_1: 95, take_profit_2: 90, take_profit_3: 85 });
  assert.equal(result.ok, true, result.reasons.join(','));
});

test('Daily loss and exposure caps reject rather than silently reduce to unsafe size', async () => {
  const { evaluateEntryRisk } = await import('../src/protection/risk-budget.mts');
  assert.ok(evaluateEntryRisk({ ...base(), realized_daily_loss: 280 }).reasons.includes('DAILY_LOSS_LIMIT_REACHED'));
  assert.ok(evaluateEntryRisk({ ...base(), open_exposure: 5000 }).reasons.includes('MAX_EXPOSURE_REACHED'));
});

test('Spread, slippage, liquidity and stale data fail closed', async () => {
  const { evaluateEntryRisk } = await import('../src/protection/risk-budget.mts');
  assert.ok(evaluateEntryRisk({ ...base(), spread_bps: 20 }).reasons.includes('SPREAD_LIMIT_EXCEEDED'));
  assert.ok(evaluateEntryRisk({ ...base(), expected_slippage_bps_per_side: 11 }).reasons.includes('SLIPPAGE_LIMIT_EXCEEDED'));
  assert.ok(evaluateEntryRisk({ ...base(), quote_volume_24h: 0 }).reasons.includes('LIQUIDITY_INPUT_INVALID'));
  assert.ok(evaluateEntryRisk({ ...base(), now_ms: base().now_ms + 100000 }).reasons.includes('MARKET_DATA_STALE_OR_INVALID'));
});

test('Missing capital, invalid stop geometry and non-finite parameters reject', async () => {
  const { evaluateEntryRisk } = await import('../src/protection/risk-budget.mts');
  assert.equal(evaluateEntryRisk({ ...base(), equity: Number.NaN }).ok, false);
  assert.equal(evaluateEntryRisk({ ...base(), stop_loss: 100 }).ok, false);
  assert.ok(evaluateEntryRisk({ ...base(), take_profit_2: 110.05 }).reasons.includes('PRICE_TICK_ALIGNMENT_TP2'));
  assert.equal(evaluateEntryRisk({ ...base(), risk_fraction: 0.2 }).ok, false);
});
