'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildQuantSignal } = require('../supabase/functions/nexus-quant-agent/signal.js');

function snapshot(overrides = {}) {
  return {
    formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.2, samples: 20 })),
    riskFilterStrength: 0.8,
    compositeAlphaScore: 0.72,
    direction: 'LONG',
    diagnostics: { atr: 100, microstructure: { spreadPass: true, liquidityPass: true, spreadBps: 2, totalDepthUsd: 500000 } },
    ...overrides,
  };
}
const candles = [{ openTime: 1_700_000_000_000 }];

test('warmup gate blocks signal until enough rolling formula observations exist', () => {
  const value = buildQuantSignal({
    snapshot: snapshot({ formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.2, samples: 3 })) }),
    candles, ticker: { bidPrice: 49999, askPrice: 50001 }, now: 1_700_000_010_000, intervalMs: 60_000,
  });
  assert.equal(value.signal_state, 'WARMUP_REQUIRED');
  assert.ok(value.blockers.includes('FORMULA_HISTORY_WARMUP_REQUIRED'));
  assert.equal(value.trade_plan, null);
});

test('signal proposal requires fresh data, formula coverage, direction, risk, spread and liquidity gates', () => {
  const value = buildQuantSignal({
    snapshot: snapshot({ riskFilterStrength: 0.3, diagnostics: { atr: 100, microstructure: { spreadPass: false, liquidityPass: false } } }),
    candles, ticker: { bidPrice: 49999, askPrice: 50001 }, now: 1_700_000_010_000, intervalMs: 60_000,
  });
  assert.equal(value.signal_state, 'NO_SIGNAL');
  assert.ok(value.blockers.includes('RISK_FILTER_REJECTED'));
  assert.ok(value.blockers.includes('SPREAD_FILTER_REJECTED'));
  assert.ok(value.blockers.includes('ORDERBOOK_LIQUIDITY_REJECTED'));
  assert.equal(value.trade_plan, null);
});

test('valid LONG signal returns proposal-only ATR stop and 1R/2R/3R targets', () => {
  const value = buildQuantSignal({
    snapshot: snapshot(), candles, ticker: { bidPrice: 49999, askPrice: 50001 },
    now: 1_700_000_010_000, intervalMs: 60_000,
  });
  assert.equal(value.signal_state, 'SIGNAL_READY');
  assert.equal(value.trade_plan.direction, 'LONG');
  assert.equal(value.trade_plan.reference_entry, 50000);
  assert.equal(value.trade_plan.stop_loss, 49250);
  assert.equal(value.trade_plan.tp1, 50750);
  assert.equal(value.trade_plan.tp2, 51500);
  assert.equal(value.trade_plan.tp3, 52250);
  assert.equal(value.safety.orders_created, false);
  assert.equal(value.safety.live_trading, false);
});

test('stale market data and neutral direction never produce a signal', () => {
  const value = buildQuantSignal({
    snapshot: snapshot({ direction: 'NEUTRAL', compositeAlphaScore: 0.1 }),
    candles, ticker: { bidPrice: 49999, askPrice: 50001 },
    now: 1_700_000_500_000, intervalMs: 60_000,
  });
  assert.equal(value.signal_state, 'NO_SIGNAL');
  assert.ok(value.blockers.includes('MARKET_DATA_STALE'));
  assert.ok(value.blockers.includes('DIRECTION_NOT_CONFIRMED'));
});
