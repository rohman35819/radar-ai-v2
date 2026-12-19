'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { openPaperPosition, unrealizedPnl, isLiquidated, fundingPayment, closePosition, validateSymbolRule } =
  require('../src/paper/leverage-accounting.mts');

const snapshot = JSON.parse(fs.readFileSync(path.join(root, 'docs/quant/binance-usdm-universe-20261218.json'), 'utf8'));
const BTC = snapshot.symbols.find((s) => s.symbol === 'BTCUSDT');
const rule = (over = {}) => ({ ...BTC, ...over });
const base = () => ({ rule: rule(), side: 'LONG', entry: 100, notionalUsd: 1000, leverage: 3,
  virtualEquityUsd: 10000, maxNotionalFraction: 0.1, feeBps: 4, slippageBps: 1 });

test('LEV-01: universe snapshot has real margin rules for all eligible symbols', () => {
  assert.equal(snapshot.counts.eligible_usdm_usdt_perpetual, 517);
  assert.equal(snapshot.symbols.length, 517);
  assert.ok(snapshot.snapshot_sha256 && snapshot.snapshot_sha256.length === 64);
  for (const s of snapshot.symbols) {
    assert.equal(s.status, 'TRADING');
    assert.equal(s.contractType, 'PERPETUAL');
    assert.equal(s.marginAsset, 'USDT');
    assert.equal(s.requiredMarginPercent, '5.0000');
    assert.equal(s.maintMarginPercent, '2.5000');
    assert.equal(s.maxLeverage, 20);
    assert.doesNotThrow(() => validateSymbolRule(s));
  }
});

test('LEV-02: initial/maintenance margin and liquidation are side-aware', () => {
  const long = openPaperPosition(base(), '2026-12-18T00:00:00.000Z');
  assert.ok(long.initialMarginUsd > long.maintenanceMarginUsd);
  assert.ok(long.liquidationPrice < long.executionPrice);
  assert.equal(long.leverage, 3);
  assert.equal(long.stepSize, BTC.stepSize);
  const short = openPaperPosition({ ...base(), side: 'SHORT' });
  assert.ok(short.liquidationPrice > short.executionPrice);
  assert.ok(Math.abs(long.liquidationPrice / long.executionPrice + short.liquidationPrice / short.executionPrice - 2) < 1e-9);
});

test('LEV-03: leverage never raises the approved notional cap', () => {
  assert.throws(() => openPaperPosition({ ...base(), notionalUsd: 1001 }), /NOTIONAL_EXPOSURE_EXCEEDED/);
  assert.throws(() => openPaperPosition({ ...base(), leverage: 21 }), /LEVERAGE_EXCEEDS_BRACKET/);
  assert.throws(() => openPaperPosition({ ...base(), virtualEquityUsd: 100 }), /NOTIONAL_EXPOSURE_EXCEEDED/);
  const lev20 = openPaperPosition({ ...base(), leverage: 20 });
  assert.equal(lev20.notionalUsd <= 1000 + 1e-6, true);
  assert.ok(lev20.initialMarginUsd < openPaperPosition(base()).initialMarginUsd);
});

test('LEV-04: unrealized PnL, funding and liquidation gap are fail-closed', () => {
  const long = openPaperPosition(base());
  assert.ok(unrealizedPnl(long, 102) > 0);
  assert.ok(unrealizedPnl(long, 98) < 0);
  const short = openPaperPosition({ ...base(), side: 'SHORT' });
  assert.ok(unrealizedPnl(short, 98) > 0);
  assert.equal(isLiquidated(long, long.liquidationPrice + 0.01), false);
  assert.equal(isLiquidated(long, long.liquidationPrice - 0.01), true);
  assert.equal(isLiquidated(short, short.liquidationPrice + 0.01), true);
  assert.ok(fundingPayment(long, 0.0001) < 0);
  assert.ok(fundingPayment(short, 0.0001) > 0);
  assert.throws(() => unrealizedPnl(long, Number.NaN), /MARK_INVALID/);
});

test('LEV-05: partial TP1/TP2/TP3 closes are exact and replayable after restart', () => {
  const original = openPaperPosition(base());
  let restored = JSON.parse(JSON.stringify(original));
  let totalNet = 0;
  for (const [price, fraction] of [[102, 0.3], [104, 0.3], [106, 0.4]]) {
    const closed = closePosition(restored, price, fraction);
    assert.ok(closed.quantity > 0);
    assert.ok(closed.feeUsd > 0 && closed.slippageUsd >= 0);
    totalNet += closed.netPnlUsd;
    restored = { ...restored, remainingFraction: closed.remainingFraction };
    // simulate worker restart by serializing again
    restored = JSON.parse(JSON.stringify(restored));
  }
  assert.equal(restored.remainingFraction, 0);
  assert.ok(totalNet > 0);
  assert.equal(closePosition(original, 102, 0.3).quantity, closePosition(original, 102, 0.3).quantity);
});

test('LEV-06: leverage bracket must match the public required margin percent', () => {
  assert.equal(validateSymbolRule(rule()).maxLeverage, 20);
  assert.throws(() => validateSymbolRule(rule({ maxLeverage: 125 })), /LEVERAGE_RULE_MISMATCH/);
  assert.throws(() => validateSymbolRule(rule({ requiredMarginPercent: '10.0000', maxLeverage: 20 })),
    /LEVERAGE_RULE_MISMATCH/);
  assert.equal(validateSymbolRule(rule({ requiredMarginPercent: '10.0000', maxLeverage: 10 })).maxLeverage, 10);
});
