import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

type FormulaRole = 'SIGNAL' | 'RISK_FILTER';

interface BatchFormula {
  readonly id: string;
  readonly name: string;
  readonly category: 'mean_reversion_statarb' | 'simulation_greeks_risk';
  readonly role: FormulaRole;
  readonly weight: number;
  readonly evaluate: (context: FormulaContext) => number | null;
}

function mean(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function sampleStdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const average = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  return sorted.length % 2 ? (upper ?? 0) : ((lower ?? 0) + (upper ?? 0)) / 2;
}

/** Strict, equally-spaced candle contract; no silently skipped bars or future data. */
function validatedReturns(context: FormulaContext): number[] | null {
  const candles = context.candles;
  if (!Number.isFinite(context.now) || candles.length < 61) return null;
  const closes: number[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;
  let interval: number | null = null;
  for (const candle of candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previousTime ||
        candle.openTime > context.now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (previousTime !== Number.NEGATIVE_INFINITY) {
      const currentInterval = candle.openTime - previousTime;
      if (!(currentInterval > 0)) return null;
      if (interval === null) interval = currentInterval;
      else if (currentInterval !== interval) return null;
    }
    previousTime = candle.openTime;
    closes.push(candle.close);
  }
  const returns: number[] = [];
  for (let index = 1; index < closes.length; index += 1) {
    const previous = closes[index - 1];
    const current = closes[index];
    if (previous === undefined || current === undefined || !(previous > 0) || !(current > 0)) return null;
    const value = Math.log(current / previous);
    if (!Number.isFinite(value)) return null;
    returns.push(value);
  }
  return returns.length >= 60 ? returns : null;
}

interface Ar1Fit {
  readonly phi: number;
  readonly longRunMean: number;
  readonly residualStdDev: number;
  readonly lastValue: number;
}

function fitStableAr1(values: readonly number[]): Ar1Fit | null {
  if (values.length < 60 || values.some((value) => !Number.isFinite(value))) return null;
  const x = values.slice(0, -1);
  const y = values.slice(1);
  const xMean = mean(x);
  const yMean = mean(y);
  let covariance = 0;
  let variance = 0;
  for (let index = 0; index < x.length; index += 1) {
    const xv = x[index];
    const yv = y[index];
    if (xv === undefined || yv === undefined) return null;
    covariance += (xv - xMean) * (yv - yMean);
    variance += (xv - xMean) ** 2;
  }
  if (!(variance > 1e-18)) return null;
  const phi = covariance / variance;
  if (!(phi > 0 && phi < 1)) return null;
  const intercept = yMean - phi * xMean;
  const longRunMean = intercept / (1 - phi);
  const residuals = x.map((value, index) => (y[index] ?? Number.NaN) - (intercept + phi * value));
  const residualStdDev = sampleStdDev(residuals);
  const lastValue = values[values.length - 1];
  if (lastValue === undefined || !Number.isFinite(longRunMean) ||
      !(residualStdDev > 1e-12) || !Number.isFinite(residualStdDev)) return null;
  return { phi, longRunMean, residualStdDev, lastValue };
}

/** Robust jump threshold based on MAD; does not classify ordinary Gaussian noise as a jump. */
function detectedJumps(returns: readonly number[]): { jumps: number[]; diffusion: number[] } | null {
  if (returns.length < 60 || returns.some((value) => !Number.isFinite(value))) return null;
  const center = median(returns);
  const mad = median(returns.map((value) => Math.abs(value - center)));
  const threshold = Math.max(4.5 * 1.4826 * mad, 1e-6);
  const jumps: number[] = [];
  const diffusion: number[] = [];
  for (const value of returns) {
    if (Math.abs(value - center) > threshold) jumps.push(value - center);
    else diffusion.push(value);
  }
  if (jumps.length < 3 || diffusion.length < 3) return null;
  return { jumps, diffusion };
}

/** Merton normal-jump variance share, estimated from robustly detected return outliers. */
function mertonJumpSafety(returns: readonly number[]): number | null {
  const sample = detectedJumps(returns);
  if (!sample || sample.jumps.length < 3) return null;
  const jumpMean = mean(sample.jumps);
  const jumpVariance = sampleStdDev(sample.jumps) ** 2;
  const intensity = sample.jumps.length / returns.length;
  const compoundJumpVariance = intensity * (jumpVariance + jumpMean ** 2);
  const diffusionVariance = sampleStdDev(sample.diffusion) ** 2;
  const modeledVariance = diffusionVariance + compoundJumpVariance;
  if (!(diffusionVariance > 1e-16) || !Number.isFinite(modeledVariance) || !(modeledVariance > 0)) return null;
  return diffusionVariance / modeledVariance;
}

/** Kou double-exponential tail variance share; empirical tail means, not a full MLE. */
function kouJumpSafety(returns: readonly number[]): number | null {
  const sample = detectedJumps(returns);
  if (!sample || sample.jumps.length < 6) return null;
  const positive = sample.jumps.filter((value) => value > 0);
  const negative = sample.jumps.filter((value) => value < 0).map((value) => Math.abs(value));
  if (positive.length < 3 || negative.length < 3) return null;
  const upProbability = positive.length / sample.jumps.length;
  const upMean = mean(positive);
  const downMean = mean(negative);
  if (!(upMean > 0) || !(downMean > 0)) return null;
  // Exponential jump magnitudes have second moment 2 * mean^2.
  const jumpSecondMoment = 2 * (upProbability * upMean ** 2 + (1 - upProbability) * downMean ** 2);
  const intensity = sample.jumps.length / returns.length;
  const compoundJumpVariance = intensity * jumpSecondMoment;
  const diffusionVariance = sampleStdDev(sample.diffusion) ** 2;
  const modeledVariance = diffusionVariance + compoundJumpVariance;
  if (!(diffusionVariance > 1e-16) || !Number.isFinite(modeledVariance) || !(modeledVariance > 0)) return null;
  return diffusionVariance / modeledVariance;
}

const BATCH24_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'vasicek_model_signal',
    name: 'Vasicek Mean-Reverting Return Model',
    category: 'mean_reversion_statarb',
    role: 'SIGNAL',
    weight: 0.8,
    evaluate: (context) => {
      const returns = validatedReturns(context);
      if (!returns) return null;
      const fit = fitStableAr1(returns);
      if (!fit) return null;
      const forecast = fit.longRunMean + fit.phi * (fit.lastValue - fit.longRunMean);
      const score = forecast / fit.residualStdDev;
      return Number.isFinite(score) ? Math.tanh(score) : null;
    },
  },
  {
    id: 'merton_jump_diffusion_risk_filter',
    name: 'Merton Jump-Diffusion Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 1.0,
    evaluate: (context) => {
      const returns = validatedReturns(context);
      return returns ? mertonJumpSafety(returns) : null;
    },
  },
  {
    id: 'kou_double_exponential_jump_risk_filter',
    name: 'Kou Double-Exponential Jump Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 1.0,
    evaluate: (context) => {
      const returns = validatedReturns(context);
      return returns ? kouJumpSafety(returns) : null;
    },
  },
];

export const BATCH24_FORMULA_IDS: readonly string[] = BATCH24_FORMULAS.map((formula) => formula.id);

export function registerBatch24Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH24_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: formula.category,
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
    });
  }
}
