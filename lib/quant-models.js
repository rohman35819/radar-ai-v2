'use strict';

// Dependency-free server-side quantitative model calculators.
// These functions calculate diagnostics only; none authorizes or submits orders.
const { calculateOptionGreeks, normalCdf } = require('./options-greeks');

function numbers(values, name, minLength = 2, maxLength = 5000) {
  if (!Array.isArray(values) || values.length < minLength || values.length > maxLength
      || values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    throw new TypeError(name + ' must be an array of ' + minLength + '..' + maxLength + ' finite numbers');
  }
  return values;
}

function pearson(x, y) {
  numbers(x, 'x'); numbers(y, 'y');
  if (x.length !== y.length) throw new RangeError('x and y must have equal length');
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = y.reduce((a, b) => a + b, 0) / y.length;
  const dx = x.map((v) => v - mx), dy = y.map((v) => v - my);
  const xx = dx.reduce((s, v) => s + v * v, 0), yy = dy.reduce((s, v) => s + v * v, 0);
  if (xx === 0 || yy === 0) return null;
  return Math.max(-1, Math.min(1, dx.reduce((s, v, i) => s + v * dy[i], 0) / Math.sqrt(xx * yy)));
}

function ols(x, y) {
  numbers(x, 'x', 3); numbers(y, 'y', 3);
  if (x.length !== y.length) throw new RangeError('x and y must have equal length');
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = y.reduce((a, b) => a + b, 0) / y.length;
  const variance = x.reduce((s, v) => s + (v - mx) ** 2, 0);
  if (variance <= 0) throw new RangeError('x must have non-zero variance');
  const beta = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / variance;
  const alpha = my - beta * mx;
  return { alpha, beta, residuals: y.map((v, i) => v - alpha - beta * x[i]) };
}

function meanStd(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, values.length - 1);
  return { mean, std: Math.sqrt(variance) };
}

function estimateVolatility(input) {
  const periods = input.periodsPerYear === undefined ? 105120 : input.periodsPerYear;
  if (!Number.isFinite(periods) || periods <= 0 || periods > 10000000) throw new RangeError('periodsPerYear invalid');
  const hasOhlc = ['opens', 'highs', 'lows', 'closes'].some((key) => input[key] !== undefined);
  let prices, returns, stats, downside;
  if (hasOhlc) {
    const opens = numbers(input.opens, 'opens', 3);
    const highs = numbers(input.highs, 'highs', 3);
    const lows = numbers(input.lows, 'lows', 3);
    const closes = numbers(input.closes, 'closes', 3);
    const n = opens.length;
    if ([highs, lows, closes].some((series) => series.length !== n)) throw new RangeError('OHLC arrays must have equal lengths');
    for (let i = 0; i < n; i += 1) {
      if ([opens[i], highs[i], lows[i], closes[i]].some((v) => v <= 0)
          || highs[i] < Math.max(opens[i], closes[i]) || lows[i] > Math.min(opens[i], closes[i])
          || highs[i] < lows[i]) throw new RangeError('Invalid OHLC candle bounds or non-positive prices');
    }
    returns = closes.slice(1).map((p, i) => Math.log(p / closes[i]));
    stats = meanStd(returns);
    downside = Math.sqrt(returns.reduce((s, r) => s + Math.min(0, r) ** 2, 0) / returns.length);
    const logRanges = [], gkTerms = [], rsTerms = [], overnight = [], openClose = [], trueRanges = [];
    for (let i = 0; i < n; i += 1) {
      const hl = Math.log(highs[i] / lows[i]);
      const co = Math.log(closes[i] / opens[i]);
      const ho = Math.log(highs[i] / opens[i]);
      const lo = Math.log(lows[i] / opens[i]);
      const hc = Math.log(highs[i] / closes[i]);
      const lc = Math.log(lows[i] / closes[i]);
      logRanges.push(hl * hl);
      gkTerms.push(0.5 * hl * hl - (2 * Math.log(2) - 1) * co * co);
      rsTerms.push(ho * hc + lo * lc);
      overnight.push(Math.log(opens[i] / (i ? closes[i - 1] : opens[i])));
      openClose.push(co);
      const prev = i ? closes[i - 1] : closes[i];
      trueRanges.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - prev), Math.abs(lows[i] - prev)));
    }
    const parkinson = Math.sqrt(Math.max(0, logRanges.reduce((a, b) => a + b, 0) / (4 * n * Math.log(2))));
    const gkVariance = gkTerms.reduce((a, b) => a + b, 0) / n;
    const garmanKlass = Math.sqrt(Math.max(0, gkVariance));
    const sampleVariance = (values) => {
      const m = values.reduce((a, b) => a + b, 0) / values.length;
      return values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1);
    };
    const yzN = n;
    const k = 0.34 / (1.34 + (yzN + 1) / (yzN - 1));
    const yzVariance = sampleVariance(overnight) + k * sampleVariance(openClose)
      + (1 - k) * (rsTerms.reduce((a, b) => a + b, 0) / yzN);
    const yangZhang = Math.sqrt(Math.max(0, yzVariance));
    const atr = trueRanges.reduce((a, b) => a + b, 0) / n;
    return {
      observations: returns.length, candleObservations: n, meanLogReturn: stats.mean,
      realizedVolatilityPerBar: stats.std, annualizedRealizedVolatility: stats.std * Math.sqrt(periods),
      downsideVolatilityPerBar: downside, periodsPerYear: periods,
      atr: atr, atrPercent: atr / closes[n - 1] * 100,
      parkinsonVolatilityPerBar: parkinson, annualizedParkinsonVolatility: parkinson * Math.sqrt(periods),
      garmanKlassVolatilityPerBar: garmanKlass, annualizedGarmanKlassVolatility: garmanKlass * Math.sqrt(periods),
      yangZhangVolatilityPerBar: yangZhang, annualizedYangZhangVolatility: yangZhang * Math.sqrt(periods),
      volatilityEstimators: ['close-to-close sample standard deviation', 'Parkinson high-low range estimator', 'Garman-Klass OHLC estimator', 'Yang-Zhang OHLC estimator'],
      yangZhangComponents: { overnightVariance: sampleVariance(overnight), openCloseVariance: sampleVariance(openClose), rogersSatchellMean: rsTerms.reduce((a, b) => a + b, 0) / yzN, weightK: k },
      annualizationNote: periods === 105120 ? 'Crypto 24/7 M5: 365 × 24 × 12 bars/year' : 'Caller-supplied annualization',
      status: 'OHLC_VOLATILITY_RESEARCH_ONLY_NOT_A_SIGNAL'
    };
  }
  prices = numbers(input.prices, 'prices', 3);
  if (prices.some((p) => p <= 0)) throw new RangeError('prices must be positive');
  returns = prices.slice(1).map((p, i) => Math.log(p / prices[i]));
  stats = meanStd(returns);
  downside = Math.sqrt(returns.reduce((s, r) => s + Math.min(0, r) ** 2, 0) / returns.length);
  return {
    observations: returns.length, meanLogReturn: stats.mean, realizedVolatilityPerBar: stats.std,
    annualizedRealizedVolatility: stats.std * Math.sqrt(periods),
    downsideVolatilityPerBar: downside, periodsPerYear: periods,
    annualizationNote: periods === 105120 ? 'Crypto 24/7 M5: 365 × 24 × 12 bars/year' : 'Caller-supplied annualization',
    status: 'CLOSE_TO_CLOSE_VOLATILITY_ONLY'
  };
}
function calculateMomentum(input) {
  const prices = numbers(input.prices, 'prices', 3);
  if (prices.some((p) => p <= 0)) throw new RangeError('prices must be positive');
  const period = input.period === undefined ? 12 : input.period;
  if (!Number.isInteger(period) || period < 1 || period >= prices.length) throw new RangeError('period must be within available price history');
  const totalReturn = prices[prices.length - 1] / prices[prices.length - 1 - period] - 1;
  const returns = prices.slice(1).map((p, i) => Math.log(p / prices[i]));
  return { periodBars: period, totalReturn, logReturn: Math.log(1 + totalReturn), latestPrice: prices[prices.length - 1],
    observations: prices.length, status: 'DESCRIPTIVE_MOMENTUM_NOT_A_TRADE_SIGNAL',
    meanBarReturn: returns.reduce((a, b) => a + b, 0) / returns.length };
}

function calculatePairs(input) {
  const a = numbers(input.pricesA, 'pricesA', 20), b = numbers(input.pricesB, 'pricesB', 20);
  if (a.length !== b.length || a.some((p) => p <= 0) || b.some((p) => p <= 0)) throw new RangeError('paired prices must be positive and equal length');
  const logA = a.map(Math.log), logB = b.map(Math.log);
  const fit = ols(logB, logA);
  const returnsA = logA.slice(1).map((v, i) => v - logA[i]);
  const returnsB = logB.slice(1).map((v, i) => v - logB[i]);
  const corr = pearson(returnsA, returnsB);
  const window = input.zscoreWindow === undefined ? Math.min(20, fit.residuals.length) : input.zscoreWindow;
  if (!Number.isInteger(window) || window < 3 || window > fit.residuals.length) throw new RangeError('zscoreWindow invalid');
  const recent = fit.residuals.slice(-window);
  const stats = meanStd(recent);
  const latest = fit.residuals[fit.residuals.length - 1];
  return { observations: a.length, hedgeRatio: fit.beta, intercept: fit.alpha, returnCorrelation: corr,
    latestSpread: latest, spreadMean: stats.mean, spreadStd: stats.std,
    latestZScore: stats.std > 0 ? (latest - stats.mean) / stats.std : null,
    cointegrationTested: false, status: 'OLS_HEDGE_RATIO_ONLY_COINTEGRATION_NOT_TESTED',
    limitations: ['Correlation and OLS do not prove cointegration.', 'Use Engle-Granger/ADF with correct residual critical values and multiple-testing correction.', 'Formation and out-of-sample windows must be separated.'] };
}

function estimateOU(input) {
  const spread = numbers(input.spread, 'spread', 20);
  const fit = ols(spread.slice(0, -1), spread.slice(1));
  const phi = fit.beta;
  const stationary = phi > 0 && phi < 1;
  const kappa = stationary ? -Math.log(phi) : null;
  return { alpha: fit.alpha, phi, mean: phi !== 1 ? fit.alpha / (1 - phi) : null,
    kappaPerBar: kappa, halfLifeBars: kappa ? Math.log(2) / kappa : null,
    residualStd: meanStd(fit.residuals).std, stationaryAR1: stationary,
    status: stationary ? 'MEAN_REVERSION_AR1_DIAGNOSTIC' : 'NO_STABLE_MEAN_REVERSION_HALF_LIFE' };
}

function hawkes(input) {
  const events = numbers(input.eventTimes, 'eventTimes', 0);
  const { horizon, mu, alpha, beta } = input;
  if (![horizon, mu, alpha, beta].every(Number.isFinite) || horizon <= 0 || mu <= 0 || alpha < 0 || beta <= 0 || alpha >= beta) {
    throw new RangeError('Require horizon>0, mu>0, alpha>=0, beta>0 and alpha<beta');
  }
  if (events.some((t, i) => t < 0 || t >= horizon || (i > 0 && t <= events[i - 1]))) throw new RangeError('eventTimes must be strictly increasing inside horizon');
  let intensity = mu, previous = 0, logSum = 0;
  for (const t of events) {
    intensity = mu + (intensity - mu) * Math.exp(-beta * (t - previous));
    logSum += Math.log(intensity);
    intensity += alpha;
    previous = t;
  }
  const compensator = mu * horizon + (alpha / beta) * events.reduce((sum, t) => sum + 1 - Math.exp(-beta * (horizon - t)), 0);
  return { logLikelihood: logSum - compensator, branchingRatio: alpha / beta,
    stationaryParameterConstraintSatisfied: true, observations: events.length,
    status: 'LIKELIHOOD_ONLY_PARAMETERS_NOT_FITTED' };
}

function kelly(input) {
  const { winProbability: p, netWinLossRatio: b } = input;
  const fraction = input.fraction === undefined ? 0.25 : input.fraction;
  if (![p, b, fraction].every(Number.isFinite) || p < 0 || p > 1 || b <= 0 || fraction <= 0 || fraction > 1) {
    throw new RangeError('Require p in [0,1], payoff ratio>0, fractional Kelly in (0,1]');
  }
  const full = Math.max(0, (b * p - (1 - p)) / b);
  return { fullKelly: full, fractionalKelly: Math.min(1, full * fraction), fraction,
    status: 'SIZING_MATH_ONLY_REQUIRES_VERIFIED_OOS_EDGE',
    warning: 'Kelly does not create alpha; do not use as an execution instruction.' };
}

function bsmPrice(input, volatility = input.volatility) {
  const { spot: s, strike: k, timeToExpiryYears: t, riskFreeRate: r = 0, dividendYield: q = 0, optionType = 'call' } = input;
  if (![s, k, t, r, q, volatility].every(Number.isFinite) || s <= 0 || k <= 0 || t < 0 || volatility < 0 || !['call', 'put'].includes(optionType)) {
    throw new RangeError('Invalid Black-Scholes input');
  }
  const ds = s * Math.exp(-q * t), dk = k * Math.exp(-r * t);
  if (t === 0 || volatility === 0) return optionType === 'call' ? Math.max(0, ds - dk) : Math.max(0, dk - ds);
  const root = Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r - q + 0.5 * volatility ** 2) * t) / (volatility * root);
  const d2 = d1 - volatility * root;
  return optionType === 'call' ? ds * normalCdf(d1) - dk * normalCdf(d2) : dk * normalCdf(-d2) - ds * normalCdf(-d1);
}

function options(input) {
  const price = bsmPrice(input);
  const greeks = calculateOptionGreeks({ ...input, volatility: input.volatility });
  let impliedVolatility = null;
  if (input.marketPrice !== undefined) {
    const marketPrice = input.marketPrice;
    if (!Number.isFinite(marketPrice) || marketPrice < 0) throw new RangeError('marketPrice invalid');
    let low = 1e-8, high = 5;
    const intrinsic = bsmPrice(input, 0);
    const upper = input.optionType === 'call' ? input.spot * Math.exp(-(input.dividendYield || 0) * input.timeToExpiryYears)
      : input.strike * Math.exp(-(input.riskFreeRate || 0) * input.timeToExpiryYears);
    if (marketPrice < intrinsic - 1e-8 || marketPrice >= upper - 1e-8) throw new RangeError('marketPrice violates Black-Scholes no-arbitrage bounds');
    for (let i = 0; i < 200; i += 1) {
      const mid = (low + high) / 2, candidate = bsmPrice(input, mid);
      if (Math.abs(candidate - marketPrice) < 1e-8) { impliedVolatility = mid; break; }
      if (candidate < marketPrice) low = mid; else high = mid;
    }
    if (impliedVolatility === null) impliedVolatility = (low + high) / 2;
  }
  return { theoreticalOptionPrice: price, impliedVolatility, greeks: greeks.greeks,
    status: 'EUROPEAN_BSM_THEORETICAL_MODEL', marketObserved: false };
}

function riskNeutralDensity(input) {
  const strikes = numbers(input.strikes, 'strikes', 3), calls = numbers(input.callPrices, 'callPrices', 3);
  if (strikes.length !== calls.length || !Number.isFinite(input.rate) || !Number.isFinite(input.timeToExpiryYears) || input.timeToExpiryYears <= 0) {
    throw new RangeError('Invalid strikes, callPrices, rate or maturity');
  }
  const steps = strikes.slice(1).map((v, i) => v - strikes[i]);
  const h = steps[0];
  if (h <= 0 || steps.some((v) => v <= 0 || Math.abs(v - h) > 1e-8 * Math.max(1, h))) throw new RangeError('strikes must be uniformly spaced and increasing');
  const density = calls.slice(1, -1).map((v, i) => Math.exp(input.rate * input.timeToExpiryYears) * (calls[i + 2] - 2 * v + calls[i]) / (h * h));
  return { strikes: strikes.slice(1, -1), rawDensity: density, hasNegativeValues: density.some((v) => v < 0),
    status: 'RAW_BREEDEN_LITZENBERGER_ESTIMATE_NOT_CALIBRATED',
    warning: 'Unsmoothed second differences are sensitive to quote noise and static-arbitrage violations.' };
}


function calculateZScore(input) {
  const values = numbers(input.values, 'values', 3);
  const window = input.window === undefined ? values.length : input.window;
  if (!Number.isInteger(window) || window < 2 || window > values.length) throw new RangeError('window invalid');
  const sample = values.slice(-window), stats = meanStd(sample);
  return { latestValue: sample[sample.length - 1], mean: stats.mean, std: stats.std,
    zScore: stats.std > 0 ? (sample[sample.length - 1] - stats.mean) / stats.std : null,
    window, status: stats.std > 0 ? 'ROLLING_ZSCORE_DIAGNOSTIC' : 'UNDEFINED_ZERO_VARIANCE' };
}

function calculatePCA(input) {
  if (!Array.isArray(input.returns) || input.returns.length < 3 || input.returns.length > 2000
      || !Array.isArray(input.returns[0]) || input.returns[0].length < 2 || input.returns[0].length > 20) {
    throw new TypeError('returns must be a 3..2000 by 2..20 matrix');
  }
  const rows = input.returns.length, cols = input.returns[0].length;
  const data = input.returns.map((row) => {
    if (!Array.isArray(row) || row.length !== cols || row.some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new TypeError('returns matrix must be rectangular and finite');
    return row.slice();
  });
  const means = Array.from({length:cols},(_,j)=>data.reduce((s,row)=>s+row[j],0)/rows);
  let centered = data.map(row=>row.map((v,j)=>v-means[j]));
  const scales = Array(cols).fill(1);
  if (input.standardize === true) {
    for(let j=0;j<cols;j++){
      const variance=centered.reduce((s,row)=>s+row[j]**2,0)/(rows-1);
      if(variance<=0)throw new RangeError('PCA cannot standardize a constant asset');
      scales[j]=Math.sqrt(variance);
    }
    centered=centered.map(row=>row.map((v,j)=>v/scales[j]));
  }
  const a=Array.from({length:cols},(_,i)=>Array.from({length:cols},(_,j)=>centered.reduce((s,row)=>s+row[i]*row[j],0)/(rows-1)));
  const vectors=Array.from({length:cols},(_,i)=>Array.from({length:cols},(_,j)=>i===j?1:0));
  for(let sweep=0;sweep<100;sweep++){
    let changed=false;
    for(let p=0;p<cols-1;p++)for(let q=p+1;q<cols;q++){
      const apq=a[p][q];if(Math.abs(apq)<1e-12)continue;changed=true;
      const tau=(a[q][q]-a[p][p])/(2*apq);
      const t=Math.sign(tau||1)/(Math.abs(tau)+Math.sqrt(1+tau*tau));
      const c=1/Math.sqrt(1+t*t),s=t*c,app=a[p][p],aqq=a[q][q];
      a[p][p]=app-t*apq;a[q][q]=aqq+t*apq;a[p][q]=a[q][p]=0;
      for(let k=0;k<cols;k++){
        if(k!==p&&k!==q){const kp=a[k][p],kq=a[k][q];a[k][p]=a[p][k]=c*kp-s*kq;a[k][q]=a[q][k]=s*kp+c*kq;}
        const vp=vectors[k][p],vq=vectors[k][q];vectors[k][p]=c*vp-s*vq;vectors[k][q]=s*vp+c*vq;
      }
    }
    if(!changed)break;
    if(sweep===99)throw new Error('PCA Jacobi eigensolver did not converge');
  }
  const order=Array.from({length:cols},(_,i)=>i).sort((i,j)=>a[j][j]-a[i][i]);
  const total=order.reduce((s,i)=>s+Math.max(0,a[i][i]),0);
  if(total<=0)throw new RangeError('PCA total variance must be positive');
  const count=input.nComponents===undefined?cols:input.nComponents;
  if(!Number.isInteger(count)||count<1||count>cols)throw new RangeError('nComponents invalid');
  const eigenvalues=order.slice(0,count).map(i=>Math.max(0,a[i][i]));
  const eigenvectors=order.slice(0,count).map(i=>vectors.map(row=>row[i]));
  const explained=eigenvalues.map(v=>v/total);
  const scores=centered.map(row=>eigenvectors.map(vector=>row.reduce((s,v,j)=>s+v*vector[j],0)));
  return {means,scales,eigenvalues,eigenvectors,explainedVarianceRatio:explained,
    cumulativeExplainedVariance:explained.reduce((acc,v,i)=>{acc.push(v+(acc[i-1]||0));return acc;},[]),
    scores,observations:rows,assets:cols,standardized:input.standardize===true,status:'PCA_RESEARCH_ONLY_FIT_TRAINING_DATA_ONLY'};
}

function calculateQuantModel(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('JSON object required');
  const model = input.model;
  let result;
  switch (model) {
    case 'zscore': result = calculateZScore(input); break;
    case 'pca': result = calculatePCA(input); break;
    case 'correlation': {
      const value = pearson(input.x, input.y);
      result = { pearsonR: value, observations: input.x.length, status: value === null ? 'UNDEFINED_CONSTANT_SERIES' : 'LINEAR_CORRELATION_ONLY' };
      break;
    }
    case 'volatility': result = estimateVolatility(input); break;
    case 'momentum': result = calculateMomentum(input); break;
    case 'pairs': result = calculatePairs(input); break;
    case 'ou': result = estimateOU(input); break;
    case 'hawkes': result = hawkes(input); break;
    case 'kelly': result = kelly(input); break;
    case 'options': result = options(input); break;
    case 'risk_neutral_density': result = riskNeutralDensity(input); break;
    default: throw new RangeError('Unsupported quant model');
  }
  return { status: 'success', model, calculatedAt: new Date().toISOString(),
    authorization: 'RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION', result };
}

module.exports = { calculateQuantModel, pearson, ols, estimateVolatility, calculateMomentum, calculatePairs, estimateOU, hawkes, kelly, bsmPrice, options, riskNeutralDensity, calculateZScore, calculatePCA };
