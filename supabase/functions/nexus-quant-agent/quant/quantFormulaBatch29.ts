import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

function validLogReturns(context: FormulaContext): number[] | null {
  const candles = context.candles;
  if (!Number.isFinite(context.now) || candles.length < 121) return null;
  const returns: number[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;
  let previousClose: number | null = null;
  let interval: number | null = null;
  for (const candle of candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previousTime ||
        candle.openTime > context.now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (previousTime !== Number.NEGATIVE_INFINITY) {
      const delta = candle.openTime - previousTime;
      if (interval === null) interval = delta;
      else if (delta !== interval) return null;
    }
    if (previousClose !== null) {
      const value = Math.log(candle.close / previousClose);
      if (!Number.isFinite(value)) return null;
      returns.push(value);
    }
    previousTime = candle.openTime;
    previousClose = candle.close;
  }
  return returns.length >= 120 ? returns.slice(-240) : null;
}

/** Solve standardized VG skew relation for a = theta * sqrt(nu) / sigma. */
function solveSkewParameter(target: number): number | null {
  if (!Number.isFinite(target) || target <= -2 || target >= 2) return null;
  const skewFunction = (value: number): number =>
    (2 * value * value * value + 3 * value) / Math.pow(1 + value * value, 1.5);
  let low = -100;
  let high = 100;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const middle = (low + high) / 2;
    if (skewFunction(middle) < target) low = middle;
    else high = middle;
  }
  const result = (low + high) / 2;
  return Number.isFinite(result) ? result : null;
}

/**
 * Method-of-moments Variance Gamma fit. Nu = excess kurtosis / 3;
 * theta/sigma is solved from standardized skew. Output is a bounded tail-risk
 * quality score, not a fitted likelihood, probability or price forecast.
 */
function varianceGammaRiskFilter(context: FormulaContext): number | null {
  const returns = validLogReturns(context);
  if (!returns || returns.length < 120) return null;
  const average = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const centered = returns.map((value) => value - average);
  const second = centered.reduce((sum, value) => sum + value * value, 0) / centered.length;
  if (!(second > 1e-14) || !Number.isFinite(second)) return null;
  const third = centered.reduce((sum, value) => sum + value ** 3, 0) / centered.length;
  const fourth = centered.reduce((sum, value) => sum + value ** 4, 0) / centered.length;
  const skewness = third / Math.pow(second, 1.5);
  const excessKurtosis = fourth / (second * second) - 3;
  if (!Number.isFinite(skewness) || !Number.isFinite(excessKurtosis) || excessKurtosis <= 0.05) return null;

  const nu = excessKurtosis / 3;
  if (!(nu > 0) || !Number.isFinite(nu)) return null;
  const standardizedSkew = skewness / Math.sqrt(nu);
  const shape = solveSkewParameter(standardizedSkew);
  if (shape === null) return null;
  const sigma = Math.sqrt(second / (1 + shape * shape));
  const theta = shape * sigma / Math.sqrt(nu);
  const drift = average - theta;
  if (![sigma, theta, drift].every(Number.isFinite) || !(sigma > 0)) return null;

  const tailBurden = nu + Math.abs(skewness) / 2;
  const score = 1 / (1 + tailBurden);
  return Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : null;
}

export const BATCH29_FORMULA_IDS: readonly string[] = ['variance_gamma_process_risk_filter'];

export function registerBatch29Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'variance_gamma_process_risk_filter',
    name: 'Variance Gamma Process Tail-Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.8,
    evaluate: varianceGammaRiskFilter,
  });
}
