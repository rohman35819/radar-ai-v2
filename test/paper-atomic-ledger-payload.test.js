'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { round } = (() => ({ round: (value, scale) => Math.round((value + Number.EPSILON) * 10 ** scale) / 10 ** scale }))();

const TASK = '11111111-1111-4111-8111-111111111111';
const SOURCE = '99999999-9999-4999-8999-999999999999';

async function mapper() {
  return import('../src/paper/atomic-ledger-payload.mts');
}

function fixture(action = 'ENTRY') {
  const margin = 300, leverage = 3, notional = 900, reference = action === 'ENTRY' ? 100 : 112;
  const execution = round(reference * (action === 'ENTRY' ? 1.0001 : 0.9999), 10);
  const quantity = notional / 100.01;
  const position = {
    id: 'paper-position-1', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
    entryPrice: 100.01, marginUsd: margin, notionalUsd: notional, leverage, quantity,
    takeProfitPrice: 110.011, stopLossPrice: 95.0095, openedAt: 1_760_000_000_000,
    score: 0.9, kellyFraction: 0.03, marginMode: 'ISOLATED',
  };
  const signal = {
    task_id: TASK, symbol: 'BTCUSDT', direction: action === 'ENTRY' ? 'LONG' : 'NEUTRAL',
    compositeAlphaScore: action === 'ENTRY' ? 0.9 : 0, reference_price: reference,
    as_of: new Date(1_760_000_000_000).toISOString(), source_task_id: SOURCE, provenance_ref: SOURCE, valid: true,
  };
  const fill = {
    fill_id: `${TASK}:paper-fill:${action.toLowerCase()}`, intent_id: TASK, symbol: 'BTCUSDT',
    side: action, quantity, reference_price: reference, execution_price: execution,
    fee_usd: round(execution * quantity * 4 / 10_000, 8),
    slippage_usd: round(reference * quantity / 10_000, 8),
    realized_pnl_usd: action === 'EXIT' ? 15 : 0, position_id: position.id,
    position_side: 'LONG', margin_usd: margin, leverage, notional_usd: notional,
    timestamp: new Date(1_760_000_000_000).toISOString(), provenance_ref: SOURCE,
  };
  const state = {
    status: action === 'ENTRY' ? 'SIGNAL_CONFIRMED' : 'SCANNING',
    equityUsd: 10_000, realisedPnlUsd: action === 'EXIT' ? 15 : 0,
    openPositions: action === 'ENTRY' ? [position] : [], log: [], equityCurve: [],
    lastEvaluatedAt: 1_760_000_000_000, paperOnly: true, liveTrading: false,
  };
  return { signal, fill, state };
}

test('maps engine LONG entry into exact private SQL RPC contract', async () => {
  const { buildAtomicPaperPayload } = await mapper();
  const value = fixture('ENTRY');
  const payload = buildAtomicPaperPayload({
    task_id: TASK, source_task_id: SOURCE, ...value, fee_bps: 4, slippage_bps: 1,
  });
  assert.equal(payload.p_intent.side, 'ENTRY_LONG');
  assert.equal(payload.p_fill.side, 'ENTRY_LONG');
  assert.equal(payload.p_fill.fill_id, `${TASK}:paper-fill`);
  assert.equal(payload.p_fill.position_id, value.fill.position_id);
  assert.equal(payload.p_fill.leverage, 3);
  assert.equal(payload.p_fill.notional_usd, 900);
  assert.equal(payload.p_fill.provenance_ref, SOURCE);
});

test('maps TP/SL exit to EXIT while preserving original position notional', async () => {
  const { buildAtomicPaperPayload } = await mapper();
  const value = fixture('EXIT');
  const payload = buildAtomicPaperPayload({
    task_id: TASK, source_task_id: SOURCE, ...value, fee_bps: 4, slippage_bps: 1,
  });
  assert.equal(payload.p_intent.side, 'EXIT');
  assert.equal(payload.p_fill.side, 'EXIT');
  assert.equal(payload.p_fill.notional_usd, 900);
  assert.equal(payload.p_fill.realised_pnl_usd, 15);
  assert.deepEqual(payload.p_state.openPositions, []);
});

test('rejects mismatched source provenance and a notional above SQL cap', async () => {
  const { buildAtomicPaperPayload } = await mapper();
  const value = fixture('ENTRY');
  assert.throws(() => buildAtomicPaperPayload({
    task_id: TASK, source_task_id: SOURCE, ...value,
    signal: { ...value.signal, provenance_ref: 'issue-287' }, fee_bps: 4, slippage_bps: 1,
  }), /PAPER_RPC_SOURCE_PROVENANCE_INVALID/);
  assert.throws(() => buildAtomicPaperPayload({
    task_id: TASK, source_task_id: SOURCE, ...value,
    fill: { ...value.fill, notional_usd: 1_100, margin_usd: 366.6666667 },
    fee_bps: 4, slippage_bps: 1,
  }), /PAPER_RPC_NOTIONAL_CAP_EXCEEDED|PAPER_RPC_POSITION_SIZING_INVALID/);
});
