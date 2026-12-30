'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const filters = { tick_size: 0.1, step_size: 0.01, min_quantity: 0.01, min_notional: 5 };

const nativeProposal = (overrides = {}) => ({
  symbol: 'BTCUSDT', direction: 'LONG', as_of: '2026-12-30T00:00:00Z',
  reference_price: 100, provenance_ref: 'paper-filters-test',
  stop_loss_price: 90, tp1_price: 105, tp2_price: 110, tp3_price: 115,
  quantity: 1.25, notional_usd: 125, real_signal: false, ...overrides,
});

const acceptedDecision = (planOverrides = {}) => ({
  decision_status: 'ACCEPTED', reason_codes: [],
  ict_bias: 'BULLISH', symbol: 'BTCUSDT', idempotency_key: 'ict-quant:paper-filters-test',
  ict_closed_candle_at: '2026-12-30T00:00:00Z',
  quant_result: {
    safety: { orders_created: false, live_trading: false, withdrawal: false },
    snapshot: { composite_alpha_score: 0.7 },
  },
  trade_plan: {
    reference_entry: 100, stop_loss: 90, tp1: 105, tp2: 110, tp3: 115,
    notional_usd: 125, quantity: 1.25, ...planOverrides,
  },
});

test('normaliseProposalFile preserves filters for native proposals and enforces tick/step alignment', async () => {
  const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
  const ok = normaliseProposalFile(nativeProposal(), filters);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.proposal.applied_filters, filters);

  const offTick = normaliseProposalFile(nativeProposal({ tp2_price: 110.03 }), filters);
  assert.equal(offTick.ok, false);
  assert.ok(offTick.reasons.includes('PRICE_TICK_ALIGNMENT'));

  const offStep = normaliseProposalFile(nativeProposal({ quantity: 1.234 }), filters);
  assert.equal(offStep.ok, false);
  assert.ok(offStep.reasons.includes('QUANTITY_STEP_ALIGNMENT'));

  const minQty = normaliseProposalFile(nativeProposal({ quantity: 0.01 }), { ...filters, min_quantity: 1 });
  assert.equal(minQty.ok, false);
  assert.ok(minQty.reasons.includes('QUANTITY_BELOW_MIN'));

  const minNotional = normaliseProposalFile(nativeProposal({ quantity: 0.01, notional_usd: 1 }), { ...filters, min_notional: 5 });
  assert.equal(minNotional.ok, false);
  assert.ok(minNotional.reasons.includes('NOTIONAL_BELOW_MIN'));

  const badFilters = normaliseProposalFile(nativeProposal(), { ...filters, tick_size: 0 });
  assert.equal(badFilters.ok, false);
  assert.ok(badFilters.reasons.includes('SYMBOL_FILTERS_INVALID'));

  assert.equal(normaliseProposalFile(nativeProposal({ tp2_price: 110.03 })).ok, true, 'legacy call stays backward compatible');
});

test('normaliseProposalFile enforces filters on ICT_QUANT_ACCEPTED_DECISION path', async () => {
  const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
  const ok = normaliseProposalFile(acceptedDecision(), filters);
  assert.equal(ok.ok, true);
  assert.equal(ok.proposal.source_type, 'ICT_QUANT_ACCEPTED_DECISION');
  assert.equal(ok.proposal.real_signal, true);
  assert.deepEqual(ok.proposal.applied_filters, filters);

  const offTick = normaliseProposalFile(acceptedDecision({ stop_loss: 90.05 }), filters);
  assert.equal(offTick.ok, false);
  assert.ok(offTick.reasons.includes('PRICE_TICK_ALIGNMENT'));

  const offStep = normaliseProposalFile(acceptedDecision({ quantity: 1.255 }), filters);
  assert.equal(offStep.ok, false);
  assert.ok(offStep.reasons.includes('QUANTITY_STEP_ALIGNMENT'));
});

test('cycle driver carries exchangeInfo filters through normaliseProposalFile', () => {
  const driver = fs.readFileSync(path.join(__dirname, '../scripts/ict-quant-paper-cycle.mjs'), 'utf8');
  assert.match(driver, /normaliseProposalFile\(sized\.decision, publicFilters\.filters\)/);
});
