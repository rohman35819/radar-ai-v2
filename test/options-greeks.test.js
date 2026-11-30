'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateOptionGreeks, normalCdf } = require('../lib/options-greeks');

const closeTo = (actual, expected, tolerance = 1e-5) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' is not within ' + tolerance + ' of ' + expected);
};

test('Black-Scholes-Merton call Greeks match a standard ATM reference case', () => {
  const result = calculateOptionGreeks({
    spot: 100, strike: 100, timeToExpiryYears: 1,
    volatility: 0.2, riskFreeRate: 0.05, optionType: 'call'
  });
  closeTo(result.greeks.delta.value, 0.63683065, 2e-5);
  closeTo(result.greeks.gamma.value, 0.01876202, 2e-5);
  closeTo(result.greeks.theta.perDay, -0.01757268, 2e-5);
  closeTo(result.greeks.vega.perUnitVolatility, 37.5240347, 2e-4);
  closeTo(result.greeks.rho.perUnitRate, 53.2324815, 2e-4);
  assert.equal(result.provenance.marketObserved, false);
});

test('put-call parity identities hold for Delta, Gamma, Vega and Rho', () => {
  const base = { spot: 42000, strike: 43000, timeToExpiryYears: 0.25, volatility: 0.65, riskFreeRate: 0.04, dividendYield: 0.01 };
  const call = calculateOptionGreeks({ ...base, optionType: 'call' }).greeks;
  const put = calculateOptionGreeks({ ...base, optionType: 'put' }).greeks;
  closeTo(call.delta.value - put.delta.value, Math.exp(-base.dividendYield * base.timeToExpiryYears));
  closeTo(call.gamma.value, put.gamma.value);
  closeTo(call.vega.perUnitVolatility, put.vega.perUnitVolatility);
  closeTo(call.rho.perUnitRate - put.rho.perUnitRate, base.strike * base.timeToExpiryYears * Math.exp(-base.riskFreeRate * base.timeToExpiryYears));
});

test('Greeks expose clear scaling for Theta, Vega and Rho', () => {
  const g = calculateOptionGreeks({ spot: 100, strike: 105, timeToExpiryYears: 0.5, volatility: 0.3, riskFreeRate: 0.02 }).greeks;
  closeTo(g.theta.perDay, g.theta.perYear / 365);
  closeTo(g.vega.perVolatilityPoint, g.vega.perUnitVolatility / 100);
  closeTo(g.rho.perRatePoint, g.rho.perUnitRate / 100);
});

test('invalid inputs are rejected instead of producing misleading values', () => {
  assert.throws(() => calculateOptionGreeks(), /finite number/);
  assert.throws(() => calculateOptionGreeks({ spot: 0, strike: 100, timeToExpiryYears: 1, volatility: 0.2 }), /spot/);
  assert.throws(() => calculateOptionGreeks({ spot: 100, strike: 100, timeToExpiryYears: 0, volatility: 0.2 }), /timeToExpiryYears/);
  assert.throws(() => calculateOptionGreeks({ spot: 100, strike: 100, timeToExpiryYears: 1, volatility: 0 }), /volatility/);
  assert.throws(() => calculateOptionGreeks({ spot: 100, strike: 100, timeToExpiryYears: 1, volatility: 0.2, optionType: 'binary' }), /optionType/);
});

test('normal CDF is symmetric and bounded', () => {
  closeTo(normalCdf(0), 0.5, 1e-7);
  closeTo(normalCdf(-1) + normalCdf(1), 1, 1e-7);
  assert.ok(normalCdf(-10) >= 0 && normalCdf(10) <= 1);
});
