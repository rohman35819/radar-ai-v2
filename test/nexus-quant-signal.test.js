'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const signalModulePromise = import('../supabase/functions/nexus-quant-agent/signal.js');

function snapshot(overrides = {}) {
  return {
    formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.2, samples: 20 })),
    riskFilterStrength: 0.8,
    compositeAlphaScore: 0.72,
    direction: 'LONG',
    diagnostics: {
      atr: 100,
      microstructure: { spreadPass: true, liquidityPass: true, spreadBps: 2, totalDepthUsd: 500000 },
    },
    ...overrides,
  };
}
const candles = [{ openTime: 1_700_000_000_000 }];
const base = {
  candles,
  ticker: { bidPrice: 49999, askPrice: 50001 },
  now: 1_700_000_070_000,
  intervalMs: 60_000,
  tickSize: '0.10',
};

test('warmup gate blocks a proposal until rolling formula history is ready', async () => {
  const { buildQuantSignal } = await signalModulePromise;
  const value = buildQuantSignal({ ...base, snapshot: snapshot({
    formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.2, samples: 3 })),
  }) });
  assert.equal(value.signal_state, 'WARMUP_REQUIRED');
  assert.ok(value.blockers.includes('FORMULA_HISTORY_WARMUP_REQUIRED'));
  assert.equal(value.trade_plan, null);
});

test('all fail-closed gates must pass before a proposal is emitted', async () => {
  const { buildQuantSignal } = await signalModulePromise;
  const value = buildQuantSignal({ ...base, tickSize: null, snapshot: snapshot({
    riskFilterStrength: 0.3,
    direction: 'NEUTRAL',
    diagnostics: { atr: 100, microstructure: { spreadPass: false, liquidityPass: false } },
  }) });
  assert.equal(value.signal_state, 'NO_SIGNAL');
  for (const code of ['RISK_FILTER_REJECTED', 'DIRECTION_NOT_CONFIRMED', 'SPREAD_FILTER_REJECTED',
    'ORDERBOOK_LIQUIDITY_REJECTED', 'TICK_SIZE_UNAVAILABLE']) {
    assert.ok(value.blockers.includes(code), code);
  }
  assert.equal(value.trade_plan, null);
  assert.equal(value.safety.orders_created, false);
});

test('LONG proposal uses tick size, ATR stop, 1R/2R/3R targets, expiry and invalidation', async () => {
  const { buildQuantSignal } = await signalModulePromise;
  const value = buildQuantSignal({ ...base, snapshot: snapshot() });
  assert.equal(value.signal_state, 'SIGNAL_READY');
  const plan = value.trade_plan;
  assert.equal(plan.direction, 'LONG');
  assert.equal(plan.reference_entry, 50000);
  assert.equal(plan.stop_loss, 49250);
  assert.equal(plan.tp1, 50750);
  assert.equal(plan.tp2, 51500);
  assert.equal(plan.tp3, 52250);
  assert.equal(plan.tick_size, '0.10');
  assert.deepEqual(plan.risk_reward, { tp1: 1, tp2: 2, tp3: 3 });
  assert.equal(plan.invalidation.type, 'CLOSED_CANDLE_BEYOND_STOP');
  assert.equal(plan.invalidation.reference, plan.stop_loss);
  assert.ok(Date.parse(plan.expires_at) > base.now);
  assert.ok(plan.stop_loss < plan.reference_entry && plan.reference_entry < plan.tp1
    && plan.tp1 < plan.tp2 && plan.tp2 < plan.tp3);
  assert.equal(value.safety.live_trading, false);
  assert.equal(value.safety.withdrawal, false);
});

test('SHORT proposal has correct loss-side stop and descending profit targets', async () => {
  const { buildQuantSignal } = await signalModulePromise;
  const value = buildQuantSignal({ ...base, snapshot: snapshot({ direction: 'SHORT', compositeAlphaScore: -0.72 }) });
  assert.equal(value.signal_state, 'SIGNAL_READY');
  const plan = value.trade_plan;
  assert.equal(plan.direction, 'SHORT');
  assert.ok(plan.stop_loss > plan.reference_entry && plan.reference_entry > plan.tp1
    && plan.tp1 > plan.tp2 && plan.tp2 > plan.tp3);
  assert.equal(plan.tick_size, '0.10');
});

test('tick-size rounding that collapses price geometry blocks the proposal', async () => {
  const { buildQuantSignal } = await signalModulePromise;
  const value = buildQuantSignal({
    ...base,
    intervalMs: 60_000,
    snapshot: snapshot({
      compositeAlphaScore: 0.66,
      diagnostics: { atr: 1e-6, microstructure: { spreadPass: true, liquidityPass: true } },
    }),
    tickSize: '1000',
  });
  assert.equal(value.signal_state, 'NO_SIGNAL');
  assert.ok(value.blockers.includes('TICK_SIZE_ROUNDING_COLLAPSE'));
  assert.equal(value.trade_plan, null);
});

test('stale market data never produces a proposal', async () => {
  const { buildQuantSignal } = await signalModulePromise;
  const value = buildQuantSignal({ ...base, now: 1_700_000_500_000, snapshot: snapshot() });
  assert.equal(value.signal_state, 'NO_SIGNAL');
  assert.ok(value.blockers.includes('MARKET_DATA_STALE'));
  assert.equal(value.trade_plan, null);
});
