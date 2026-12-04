'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatQuantOutput } = require('../supabase/functions/nexus-agent-runtime/quant-output.js');

function result(overrides = {}) {
  return {
    status: 'analysis_complete', symbol: 'BTCUSDT', timeframe: 'H1', as_of: '2026-12-04T10:00:00.000Z',
    engine: { formula_count: 186, evaluated_count: 134, history_ready_count: 90, warmup_bars: 20 },
    snapshot: {
      signal_state: 'SIGNAL_READY', direction: 'LONG', composite_alpha_score: 0.72,
      risk_filter_strength: 0.8, blockers: [],
      trade_plan: { direction: 'LONG', status: 'PROPOSAL_ONLY', stop_loss: 49000, tp1: 51000, tp2: 52000, tp3: 53000 },
      market_quality: { data_fresh: true, spread_pass: true, liquidity_pass: true },
    },
    safety: { proposal_only: true, paper_only: true, testnet_orders_enabled: false, live_trading: false, withdrawal: false, orders_created: false },
    ...overrides,
  };
}

test('NEXUS task output preserves the quant proposal and all safety gates', () => {
  const detail = formatQuantOutput(result());
  const payload = JSON.parse(detail.slice('quant.analyze:'.length));
  assert.equal(payload.signal_state, 'SIGNAL_READY');
  assert.equal(payload.direction, 'LONG');
  assert.equal(payload.trade_plan.status, 'PROPOSAL_ONLY');
  assert.equal(payload.trade_plan.tp3, 53000);
  assert.equal(payload.safety.orders_created, false);
  assert.equal(payload.safety.live_trading, false);
});

test('NEXUS rejects any quant response that does not explicitly keep order gates closed', () => {
  assert.throws(() => formatQuantOutput(result({ safety: { live_trading: true, withdrawal: false, orders_created: false, testnet_orders_enabled: false } })), /safety_contract/);
  assert.throws(() => formatQuantOutput(result({ safety: undefined })), /safety_contract/);
});

test('NEXUS rejects oversized persisted quant output', () => {
  assert.throws(() => formatQuantOutput(result({ snapshot: { signal_state: 'NO_SIGNAL', blockers: ['X'.repeat(2200)] } })), /quant_result_too_large/);
});
