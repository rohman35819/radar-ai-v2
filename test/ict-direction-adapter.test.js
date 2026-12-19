'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const { ictBiasToDirection } = require('../src/paper/ict-direction.mts');

function ledgerRow(bias, direction) {
  const sign = direction === 'LONG' ? 1 : -1;
  return {
    decision_status: 'ACCEPTED', reason_codes: [], ict_bias: bias,
    symbol: 'BTCUSDT', timeframe: 'W1', ict_closed_candle_at: '2026-12-14T00:00:00.000Z',
    idempotency_key: `ict-decision:${bias}:${direction}`,
    trade_plan: { reference_entry: 100, stop_loss: 100 - sign * 2, tp1: 100 + sign * 2,
      tp2: 100 + sign * 4, tp3: 100 + sign * 6, risk_reward: { tp1: 1, tp2: 2, tp3: 3 } },
    quant_result: { safety: { orders_created: false, live_trading: false, withdrawal: false },
      snapshot: { composite_alpha_score: sign * 0.8 } },
  };
}

test('ID-01: ledger bias vocabulary maps to paper side without inventing a direction', () => {
  assert.equal(ictBiasToDirection('BULLISH'), 'LONG');
  assert.equal(ictBiasToDirection('BEARISH'), 'SHORT');
  assert.equal(ictBiasToDirection('LONG'), 'LONG');
  assert.equal(ictBiasToDirection('SHORT'), 'SHORT');
  assert.equal(ictBiasToDirection('NEUTRAL'), null);
  assert.equal(ictBiasToDirection(null), null);
  assert.equal(ictBiasToDirection(undefined), null);
  assert.equal(ictBiasToDirection(0), null);
});

test('ID-02: a genuine BEARISH ACCEPTED ledger row is risk-sized instead of rejected', async () => {
  const { sizeAcceptedDecision } = await import('../src/paper/decision-sizing.mts');
  const { PAPER_MVP_CONFIG } = await import('../src/paper/mvp-config.mts');
  const sized = sizeAcceptedDecision(ledgerRow('BEARISH', 'SHORT'), PAPER_MVP_CONFIG, { current_exposure: 0 });
  assert.equal(sized.ok, true, JSON.stringify(sized.reasons ?? []));
  assert.ok(sized.decision.trade_plan.notional_usd > 0);
  assert.ok(sized.decision.trade_plan.quantity > 0);
});

test('ID-03: a genuine BULLISH ACCEPTED ledger row normalises into a paper proposal', async () => {
  const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
  const row = ledgerRow('BULLISH', 'LONG');
  row.trade_plan.notional_usd = 1000;
  row.trade_plan.quantity = 10;
  const result = normaliseProposalFile(row);
  assert.equal(result.ok, true, JSON.stringify(result.reasons ?? []));
  assert.equal(result.proposal.direction, 'LONG');
  assert.equal(result.proposal.real_signal, true);
  assert.equal(result.proposal.reference_price, 100);
});

test('ID-04: NEUTRAL still fails closed in both adapters', async () => {
  const { sizeAcceptedDecision } = await import('../src/paper/decision-sizing.mts');
  const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
  const { PAPER_MVP_CONFIG } = await import('../src/paper/mvp-config.mts');
  const sized = sizeAcceptedDecision(ledgerRow('NEUTRAL', 'LONG'), PAPER_MVP_CONFIG);
  assert.equal(sized.ok, false);
  assert.ok(sized.reasons.includes('DIRECTION_INVALID'));
  const normalised = normaliseProposalFile(ledgerRow('NEUTRAL', 'LONG'));
  assert.equal(normalised.ok, false);
  assert.ok(normalised.reasons.includes('ICT_BIAS_INVALID'));
});

test('ID-05: full adapter chain turns a real-vocabulary ACCEPTED row into an executable proposal', async () => {
  const { sizeAcceptedDecision } = await import('../src/paper/decision-sizing.mts');
  const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
  const { validateProposalLevels } = await import('../src/paper/staged-exit.mts');
  const { PAPER_MVP_CONFIG } = await import('../src/paper/mvp-config.mts');
  const row = ledgerRow('BEARISH', 'SHORT');
  const sized = sizeAcceptedDecision(row, PAPER_MVP_CONFIG, { current_exposure: 0 });
  assert.equal(sized.ok, true, JSON.stringify(sized.reasons ?? []));
  const proposal = normaliseProposalFile(sized.decision);
  assert.equal(proposal.ok, true, JSON.stringify(proposal.reasons ?? []));
  assert.equal(proposal.proposal.direction, 'SHORT');
  const levels = validateProposalLevels(proposal.proposal, PAPER_MVP_CONFIG);
  assert.equal(levels.ok, true, JSON.stringify(levels.reasons ?? []));
});

test('ID-06: the ledger vocabulary constraint remains the authority', () => {
  const sql = readFileSync(path.join(__dirname, '../supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql'), 'utf8');
  assert.match(sql, /ict_bias text not null check \(ict_bias in \('BULLISH','BEARISH','NEUTRAL'\)\)/);
  // The adapter must accept every ledger-legal directional value.
  for (const bias of ['BULLISH', 'BEARISH']) {
    assert.ok(ictBiasToDirection(bias), `missing mapping for ledger bias ${bias}`);
  }
  assert.equal(ictBiasToDirection('NEUTRAL'), null);
});
