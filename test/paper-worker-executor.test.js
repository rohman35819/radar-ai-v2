'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const TASK = '11111111-1111-4111-8111-111111111111';
const SOURCE = '99999999-9999-4999-8999-999999999999';

function market(symbol, price, now) {
  const bids = Array.from({ length: 5 }, (_, i) => ({ price: price * (0.99999 - i * 0.00001), qty: 10_000 }));
  const asks = Array.from({ length: 5 }, (_, i) => ({ price: price * (1.00001 + i * 0.00001), qty: 10_000 }));
  return {
    symbol,
    ticker: { symbol, bidPrice: price * 0.99999, bidQty: 10_000, askPrice: price * 1.00001, askQty: 10_000 },
    orderBook: { bids, asks }, orderBookHistory: [], trades: [],
    derivatives: { fundingRates: [], openInterest: [], longShortRatios: [], updatedAt: now },
    candlesByTimeframe: { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] },
    lastPrice: price, updatedAt: now,
  };
}

function signal(now, direction = 'LONG', price = 100) {
  return {
    task_id: TASK, source_task_id: SOURCE, provenance_ref: SOURCE,
    symbol: 'BTCUSDT', timeframe: 'M5', direction,
    compositeAlphaScore: direction === 'NEUTRAL' ? 0 : 0.9,
    reference_price: price, as_of: new Date(now - 1_000).toISOString(),
    valid: true, risk_filter_strength: 1, atr: 0.2, kelly_fraction: 0.03,
  };
}

test('worker executor requires fresh real market snapshot and returns engine-derived LONG fill', async () => {
  const { executePaperWorkerCycle } = await import('../src/paper/paper-worker-executor.mts');
  const now = Date.now();
  const result = executePaperWorkerCycle({
    signal: signal(now), market: market('BTCUSDT', 100, now), previous_state: null,
    now_ms: now, fee_bps: 4, slippage_bps: 1,
  });
  assert.equal(result.status, 'filled');
  assert.equal(result.fill.side, 'ENTRY_LONG');
  assert.equal(result.fill.position_side, undefined);
  assert.equal(result.fill.quantity, result.state.openPositions[0].quantity);
  assert.equal(result.fill.leverage, 3);
  assert.ok(result.fill.notional_usd <= 1_000);
  assert.ok(result.fill.execution_price > result.fill.reference_price);
});

test('worker executor closes a hydrated position through TP with an adverse EXIT fill', async () => {
  const { executePaperWorkerCycle } = await import('../src/paper/paper-worker-executor.mts');
  const now = Date.now();
  const entry = executePaperWorkerCycle({
    signal: signal(now), market: market('BTCUSDT', 100, now), previous_state: null,
    now_ms: now, fee_bps: 4, slippage_bps: 1,
  });
  const exitSignal = signal(now + 1_000, 'NEUTRAL', 105);
  exitSignal.task_id = '22222222-2222-4222-8222-222222222222';
  const exit = executePaperWorkerCycle({
    signal: exitSignal, market: market('BTCUSDT', 105, now + 1_000), previous_state: entry.state,
    now_ms: now + 1_000, fee_bps: 4, slippage_bps: 1,
  });
  assert.equal(exit.status, 'filled');
  assert.equal(exit.fill.side, 'EXIT');
  assert.equal(exit.state.openPositions.length, 0);
  assert.equal(exit.fill.quantity, entry.fill.quantity);
  assert.ok(exit.fill.execution_price < exit.fill.reference_price);
  assert.ok(exit.fill.realized_pnl_usd > 0);
});

test('worker executor refuses stale or synthetic market snapshots', async () => {
  const { executePaperWorkerCycle } = await import('../src/paper/paper-worker-executor.mts');
  const now = Date.now();
  assert.throws(() => executePaperWorkerCycle({
    signal: { ...signal(now), as_of: new Date(now - 120_000).toISOString() },
    market: market('BTCUSDT', 100, now), previous_state: null,
    now_ms: now, fee_bps: 4, slippage_bps: 1,
  }), /PAPER_WORKER_SIGNAL_INVALID/);
  const badMarket = market('BTCUSDT', 100, now);
  badMarket.orderBook = null;
  assert.throws(() => executePaperWorkerCycle({
    signal: signal(now), market: badMarket, previous_state: null,
    now_ms: now, fee_bps: 4, slippage_bps: 1,
  }), /PAPER_WORKER_MARKET_SNAPSHOT_INVALID/);
});
