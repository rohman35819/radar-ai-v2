'use strict';

// Theoretical Black-Scholes-Merton Greeks for European vanilla options.
// Inputs use decimal annual volatility/rates and time to expiry in years.
// This module does not fetch or imply live options-market observations.

const SQRT_2 = Math.sqrt(2);
const SQRT_2PI = Math.sqrt(2 * Math.PI);

function normalPdf(x) {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

// Abramowitz-Stegun 7.1.26 approximation; maximum absolute error is ~1.5e-7.
function normalCdf(x) {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / SQRT_2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * erf);
}

function calculateOptionGreeks(input = {}) {
  const { spot, strike, timeToExpiryYears, volatility, riskFreeRate = 0, dividendYield = 0, optionType = 'call' } = input;
  const numeric = { spot, strike, timeToExpiryYears, volatility, riskFreeRate, dividendYield };
  for (const [name, value] of Object.entries(numeric)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(name + ' must be a finite number');
    }
  }
  if (spot <= 0) throw new RangeError('spot must be greater than zero');
  if (strike <= 0) throw new RangeError('strike must be greater than zero');
  if (timeToExpiryYears <= 0) throw new RangeError('timeToExpiryYears must be greater than zero');
  if (volatility <= 0) throw new RangeError('volatility must be greater than zero');
  if (optionType !== 'call' && optionType !== 'put') throw new RangeError('optionType must be call or put');

  const sqrtT = Math.sqrt(timeToExpiryYears);
  const discountSpot = Math.exp(-dividendYield * timeToExpiryYears);
  const discountStrike = Math.exp(-riskFreeRate * timeToExpiryYears);
  const d1 = (Math.log(spot / strike) + (riskFreeRate - dividendYield + 0.5 * volatility * volatility) * timeToExpiryYears) / (volatility * sqrtT);
  const d2 = d1 - volatility * sqrtT;
  const pdfD1 = normalPdf(d1);
  const gamma = discountSpot * pdfD1 / (spot * volatility * sqrtT);
  const vega = spot * discountSpot * pdfD1 * sqrtT;
  const commonTheta = -(spot * discountSpot * pdfD1 * volatility) / (2 * sqrtT);

  let delta;
  let theta;
  let rho;
  if (optionType === 'call') {
    delta = discountSpot * normalCdf(d1);
    theta = commonTheta - riskFreeRate * strike * discountStrike * normalCdf(d2)
      + dividendYield * spot * discountSpot * normalCdf(d1);
    rho = strike * timeToExpiryYears * discountStrike * normalCdf(d2);
  } else {
    delta = discountSpot * (normalCdf(d1) - 1);
    theta = commonTheta + riskFreeRate * strike * discountStrike * normalCdf(-d2)
      - dividendYield * spot * discountSpot * normalCdf(-d1);
    rho = -strike * timeToExpiryYears * discountStrike * normalCdf(-d2);
  }

  return {
    model: 'black-scholes-merton',
    optionType,
    inputs: { spot, strike, timeToExpiryYears, volatility, riskFreeRate, dividendYield },
    intermediates: { d1, d2 },
    greeks: {
      delta: { value: delta, unit: 'option-price per underlying-price unit' },
      gamma: { value: gamma, unit: 'option-price per underlying-price unit squared' },
      theta: {
        perYear: theta,
        perDay: theta / 365,
        unit: 'option-price units per year; perDay assumes 365 calendar days'
      },
      vega: {
        perUnitVolatility: vega,
        perVolatilityPoint: vega / 100,
        unit: 'option-price units per 1.00 volatility change; perVolatilityPoint is per 1 percentage point'
      },
      rho: {
        perUnitRate: rho,
        perRatePoint: rho / 100,
        unit: 'option-price units per 1.00 rate change; perRatePoint is per 1 percentage point'
      }
    },
    provenance: {
      kind: 'theoretical_estimate',
      marketObserved: false,
      warning: 'Model-derived Greeks only; not exchange-observed option Greeks or a trading signal.'
    }
  };
}

module.exports = { calculateOptionGreeks, normalCdf, normalPdf };
