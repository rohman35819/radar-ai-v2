import type { Candle, FormulaContext, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
  W1: 7 * 24 * 60 * 60_000,
};
const BLOCK_RETURNS = 5;
const MIN_VARIANCE_STATES = 60;
const EPSILON = 1e-18;

interface CirFit {
  readonly meanReversion: number;
  readonly longRunVariance: number;
  readonly volatilityOfVariance: number;
  readonly decay: number;
}

function strictLogReturns(candles: readonly Candle[], now: number, intervalMs: number): number[] | null {
  if (!Number.isFinite(now) || candles.length < BLOCK_RETURNS * MIN_VARIANCE_STATES + 1) return null;
  const returns: number[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;
  let previousClose: number | null = null;
  for (const candle of candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previousTime ||
        candle.openTime > now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (previousTime !== Number.NEGATIVE_INFINITY && candle.openTime - previousTime !== intervalMs) return null;
    if (previousClose !== null) {
      const value = Math.log(candle.close / previousClose);
      if (!Number.isFinite(value)) return null;
      returns.push(value);
    }
    previousTime = candle.openTime;
    previousClose = candle.close;
  }
  return returns.length >= BLOCK_RETURNS * MIN_VARIANCE_STATES ? returns : null;
}

function realizedVarianceStates(returns: readonly number[]): number[] | null {
  const states: number[] = [];
  for (let start = 0; start + BLOCK_RETURNS <= returns.length; start += BLOCK_RETURNS) {
    let sumSquares = 0;
    for (let offset = 0; offset < BLOCK_RETURNS; offset += 1) {
      const value = returns[start + offset];
      if (value === undefined || !Number.isFinite(value)) return null;
      sumSquares += value * value;
    }
    const variance = sumSquares / BLOCK_RETURNS;
    if (!Number.isFinite(variance) || variance <= EPSILON) return null;
    states.push(variance);
  }
  return states.length >= MIN_VARIANCE_STATES ? states : null;
}

/**
 * Fits the exact CIR conditional mean by weighted regression:
 * E[V(t+dt)|V(t)] = theta + (V(t)-theta) exp(-kappa*dt).
 * Conditional residual variance is then used to estimate sigma^2.
 * This is a weighted conditional-moment estimator, not continuous-time MLE.
 */
function fitCir(states: readonly number[]): CirFit | null {
  if (states.length < MIN_VARIANCE_STATES) return null;
  const count = states.length - 1;
  if (count < MIN_VARIANCE_STATES - 1) return null;

  let sumW = 0;
  let sumWX = 0;
  let sumWY = 0;
  let sumWXX = 0;
  let sumWXY = 0;
  for (let index = 0; index < count; index += 1) {
    const current = states[index];
    const next = states[index + 1];
    if (current === undefined || next === undefined ||
        !Number.isFinite(current) || !Number.isFinite(next) || current <= EPSILON || next <= EPSILON) return null;
    const weight = 1 / current;
    sumW += weight;
    sumWX += weight * current;
    sumWY += weight * next;
    sumWXX += weight * current * current;
    sumWXY += weight * current * next;
  }

  const denominator = sumW * sumWXX - sumWX * sumWX;
  const scale = Math.max(1, Math.abs(sumW * sumWXX), Math.abs(sumWX * sumWX));
  if (!Number.isFinite(denominator) || denominator <= Number.EPSILON * scale) return null;
  const decay = (sumW * sumWXY - sumWX * sumWY) / denominator;
  const intercept = (sumWY - decay * sumWX) / sumW;
  if (!Number.isFinite(decay) || decay <= 0 || decay >= 1 ||
      !Number.isFinite(intercept) || intercept <= 0) return null;

  const longRunVariance = intercept / (1 - decay);
  const meanReversion = -Math.log(decay) / BLOCK_RETURNS;
  if (!Number.isFinite(longRunVariance) || longRunVariance <= EPSILON ||
      !Number.isFinite(meanReversion) || meanReversion <= 0) return null;

  let standardizedResidualSquares = 0;
  for (let index = 0; index < count; index += 1) {
    const current = states[index];
    const next = states[index + 1];
    if (current === undefined || next === undefined) return null;
    const conditionalVarianceScale =
      (current * decay * (1 - decay) / meanReversion) +
      (longRunVariance * (1 - decay) ** 2 / (2 * meanReversion));
    const residual = next - (intercept + decay * current);
    if (!Number.isFinite(conditionalVarianceScale) || conditionalVarianceScale <= EPSILON ||
        !Number.isFinite(residual)) return null;
    standardizedResidualSquares += (residual * residual) / conditionalVarianceScale;
  }
  const varianceOfVariance = standardizedResidualSquares / Math.max(1, count - 2);
  if (!Number.isFinite(varianceOfVariance) || varianceOfVariance <= EPSILON) return null;
  const volatilityOfVariance = Math.sqrt(varianceOfVariance);
  if (!Number.isFinite(volatilityOfVariance) || volatilityOfVariance <= 0) return null;

  return { meanReversion, longRunVariance, volatilityOfVariance, decay };
}

function cirVarianceStateSignal(context: FormulaContext): number | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  const returns = strictLogReturns(context.candles, context.now, intervalMs);
  if (!returns) return null;
  const states = realizedVarianceStates(returns);
  if (!states) return null;
  const fit = fitCir(states);
  if (!fit) return null;

  const currentVariance = states[states.length - 1];
  if (currentVariance === undefined || !Number.isFinite(currentVariance) || currentVariance <= EPSILON) return null;
  const expectedNextVariance =
    fit.longRunVariance + (currentVariance - fit.longRunVariance) * fit.decay;
  const conditionalVarianceScale =
    (currentVariance * fit.decay * (1 - fit.decay) / fit.meanReversion) +
    (fit.longRunVariance * (1 - fit.decay) ** 2 / (2 * fit.meanReversion));
  const conditionalVariance = fit.volatilityOfVariance ** 2 * conditionalVarianceScale;
  if (!Number.isFinite(expectedNextVariance) || expectedNextVariance <= 0 ||
      !Number.isFinite(conditionalVariance) || conditionalVariance <= EPSILON) return null;

  // Direction comes from recent price drift; the CIR state supplies the forecast-volatility scale.
  // Uncertainty in the next variance state shrinks the signal rather than becoming directional alpha.
  const recentReturns = returns.slice(-20);
  if (recentReturns.length !== 20) return null;
  const recentMeanReturn = recentReturns.reduce((sum, value) => sum + value, 0) / recentReturns.length;
  const forecastVolatility = Math.sqrt(expectedNextVariance);
  const stateUncertainty = Math.sqrt(conditionalVariance) / expectedNextVariance;
  const confidence = 1 / (1 + stateUncertainty);
  const standardizedDrift = recentMeanReturn / forecastVolatility;
  const score = Math.tanh(standardizedDrift) * confidence;
  return Number.isFinite(score) ? score : null;
}

export const BATCH38_FORMULA_IDS: readonly string[] = ['cir_variance_state_signal'];

export function registerBatch38Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'cir_variance_state_signal',
    name: 'Cox-Ingersoll-Ross Variance-State Signal',
    category: 'simulation_greeks_risk',
    role: 'SIGNAL',
    weight: 0.65,
    evaluate: cirVarianceStateSignal,
  });
}
