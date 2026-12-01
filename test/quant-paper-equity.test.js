'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function modules() {
  const engine = await import('../src/quant/quantEngine.ts');
  const feeder = await import('../src/quant/quantFeeder.ts');
  return { engine, feeder };
}

function paperMarket(price, timestamp) {
  return {
    symbol: 'BTCUSDT',
    ticker: {
      symbol: 'BTCUSDT',
      bidPrice: price * 0.9995,
      bidQty: 100,
      askPrice: price * 1.0005,
      askQty: 100,
    },
    orderBook: {
      bids: Array.from({ length: 10 }, (_, i) => ({ price: price * (0.9995 - i * 0.0001), qty: 100 })),
      asks: Array.from({ length: 10 }, (_, i) => ({ price: price * (1.0005 + i * 0.0001), qty: 100 })),
    },
    candlesByTimeframe: { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] },
    lastPrice: price,
    updatedAt: timestamp,
  };
}

function snapshot(timestamp, direction = 'NEUTRAL') {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    compositeAlphaScore: direction === 'LONG' ? 0.9 : 0,
    categoryScores: {
      return_momentum_volatility: 0,
      mean_reversion_statarb: 0,
      simulation_greeks_risk: 0,
    },
    roleScores: { SIGNAL: 0, RISK_FILTER: 1, RET: 0, SIZING: 0 },
    riskFilterStrength: 1,
    sizingScore: 0,
    formulas: [],
    diagnostics: { atr: 0.2, kellyFraction: 0.05 },
    direction,
    evaluatedAt: timestamp,
    paperOnly: true,
    liveTrading: false,
  };
}

test('PaperExecutionEngine records mark-to-market strategy equity with monotone timestamps', async () => {
  const { feeder } = await modules();
  const executor = new feeder.PaperExecutionEngine({
    startingEquityUsd: 1000,
    maxActivePositions: 1,
    cooldownMs: 0,
    minMarginUsd: 10,
    minFractionWhenConfirmed: 0.05,
    maxMarginFractionPerTrade: 0.1,
    minBookLiquidityUsd: 1,
    maxSpreadBps: 20,
    requireOrderBook: true,
    signalThreshold: 0.1,
    maxDataAgeMs: 120_000,
  });
  const start = 1_700_000_000_000;
  executor.evaluate(snapshot(start, 'LONG'), paperMarket(100, start));
  assert.equal(executor.getState().openPositions.length, 1);
  for (let i = 1; i <= 40; i += 1) {
    const timestamp = start + i * 60_000;
    const price = 100 + Math.sin(i * 0.8) * 0.2;
    executor.evaluate(snapshot(timestamp), paperMarket(price, timestamp));
  }
  const curve = executor.getEquityCurve();
  assert.equal(curve.length, 41);
  assert.ok(curve.every((point) => Number.isFinite(point.equity) && point.equity > 0));
  assert.ok(curve.every((point, index) => index === 0 || point.timestamp > curve[index - 1].timestamp));
  assert.notEqual(curve[0].equity, curve[curve.length - 1].equity);
  assert.equal(executor.getState().equityCurve.length, 41);
  assert.equal(executor.getState().liveTrading, false);
});

test('Sortino and Omega consume the paper equity curve and do not proxy underlying candles', async () => {
  const { engine, feeder } = await modules();
  const executor = new feeder.PaperExecutionEngine({
    startingEquityUsd: 1000, maxActivePositions: 1, cooldownMs: 0,
    minMarginUsd: 10, minFractionWhenConfirmed: 0.05, maxMarginFractionPerTrade: 0.1,
    minBookLiquidityUsd: 1, maxSpreadBps: 20, requireOrderBook: true,
    signalThreshold: 0.1, maxDataAgeMs: 120_000,
  });
  const start = 1_700_000_000_000;
  for (let i = 0; i <= 60; i += 1) {
    const timestamp = start + i * 60_000;
    const price = 100 + Math.sin(i * 0.8) * 0.2;
    executor.evaluate(snapshot(timestamp, i === 0 ? 'LONG' : 'NEUTRAL'), paperMarket(price, timestamp));
  }
  const candles = Array.from({ length: 80 }, (_, i) => {
    const close = 100 + Math.sin(i * 0.7) * 0.2 + i * 0.001;
    return {
      openTime: start + i * 60_000,
      open: close, high: close * 1.002, low: close * 0.998, close, volume: 1000 + i,
    };
  });
  const quant = new engine.QuantFormulaEngine({}, false);
  engine.registerBatch11Formulas(quant);
  const base = {
    symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: candles,
    ticker: null, orderBook: null, peerCandles: {}, now: start + 61 * 60_000,
  };
  const withoutEquity = quant.evaluateAll(base);
  assert.equal(withoutEquity.formulas.find((item) => item.id === 'sortino_ratio_signal').raw, null);
  assert.equal(withoutEquity.formulas.find((item) => item.id === 'omega_ratio_signal').raw, null);
  const withEquity = quant.evaluateAll({ ...base, equityCurve: executor.getEquityCurve() });
  assert.ok(Number.isFinite(withEquity.formulas.find((item) => item.id === 'sortino_ratio_signal').raw));
  assert.ok(Number.isFinite(withEquity.formulas.find((item) => item.id === 'omega_ratio_signal').raw));
});

test('Quant Trading HUD shows paper sizing separately and passes real paper equity to the engine', async () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require.resolve('../src/quant/QuantTradingView.tsx'), 'utf8');
  assert.match(source, /equityCurve:\s*this\.options\.executor\.getEquityCurve\(\)/);
  assert.match(source, /PAPER SIZING/);
  assert.match(source, /active\.sizingScore/);
});
