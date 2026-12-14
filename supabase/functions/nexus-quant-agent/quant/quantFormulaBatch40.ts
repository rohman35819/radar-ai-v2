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
const MIN_RETURNS = 120;
const MAX_RETURNS = 250;
const PAIR_COUNT = 1024;
const HORIZON_BARS = 24;
const EPSILON = 1e-12;

function strictLogReturns(candles: readonly Candle[], now: number, intervalMs: number): number[] | null {
  if (!Number.isFinite(now) || candles.length < MIN_RETURNS + 1) return null;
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
  return returns.length >= MIN_RETURNS ? returns.slice(-MAX_RETURNS) : null;
}

function sampleMoments(values: readonly number[]): { mean: number; deviation: number } | null {
  if (values.length < MIN_RETURNS || values.some((value) => !Number.isFinite(value))) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  const deviation = Math.sqrt(variance);
  return Number.isFinite(mean) && Number.isFinite(deviation) && deviation > 1e-10
    ? { mean, deviation } : null;
}

function seededUniform(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function seededNormal(random: () => number): number {
  const u1 = Math.max(random(), EPSILON);
  const u2 = random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function pathMaximumDrawdown(mean: number, deviation: number, normals: readonly number[], sign: 1 | -1): number | null {
  let cumulative = 0;
  let peak = 0;
  let maximum = 0;
  for (const normal of normals) {
    cumulative += mean + sign * deviation * normal;
    if (!Number.isFinite(cumulative)) return null;
    peak = Math.max(peak, cumulative);
    maximum = Math.max(maximum, peak - cumulative);
  }
  return Number.isFinite(maximum) ? maximum : null;
}

export interface AntitheticDrawdownEstimate {
  readonly score: number;
  readonly expectedDrawdown: number;
  readonly pairCovariance: number;
}

/**
 * Estimates expected 24-bar maximum drawdown with antithetic pairs.
 * Each Z path is paired with -Z. We only publish a score when the observed
 * paired-payoff covariance is negative, the condition for variance reduction
 * versus independent sampling of the same total path count.
 */
export function estimateAntitheticDrawdown(context: FormulaContext): AntitheticDrawdownEstimate | null {
  const interval = TIMEFRAME_MS[context.timeframe];
  const returns = strictLogReturns(context.candles, context.now, interval);
  if (!returns || !Number.isFinite(context.config.seed)) return null;
  const moments = sampleMoments(returns);
  if (!moments) return null;

  const random = seededUniform((context.config.seed ^ 0x414e5449) >>> 0);
  const positive: number[] = [];
  const negative: number[] = [];
  const pairMeans: number[] = [];
  for (let pair = 0; pair < PAIR_COUNT; pair += 1) {
    const normals = Array.from({ length: HORIZON_BARS }, () => seededNormal(random));
    const up = pathMaximumDrawdown(moments.mean, moments.deviation, normals, 1);
    const down = pathMaximumDrawdown(moments.mean, moments.deviation, normals, -1);
    if (up === null || down === null) return null;
    positive.push(up);
    negative.push(down);
    pairMeans.push((up + down) / 2);
  }

  const meanPositive = positive.reduce((sum, value) => sum + value, 0) / PAIR_COUNT;
  const meanNegative = negative.reduce((sum, value) => sum + value, 0) / PAIR_COUNT;
  let covarianceSum = 0;
  for (let index = 0; index < PAIR_COUNT; index += 1) {
    const a = positive[index];
    const b = negative[index];
    if (a === undefined || b === undefined) return null;
    covarianceSum += (a - meanPositive) * (b - meanNegative);
  }
  const pairCovariance = covarianceSum / (PAIR_COUNT - 1);
  const expectedDrawdown = pairMeans.reduce((sum, value) => sum + value, 0) / PAIR_COUNT;
  const budget = 3 * moments.deviation * Math.sqrt(HORIZON_BARS);
  if (!Number.isFinite(pairCovariance) || pairCovariance >= 0 ||
      !Number.isFinite(expectedDrawdown) || !Number.isFinite(budget) || budget <= 0) return null;
  return {
    score: Math.max(0, Math.min(1, 1 - expectedDrawdown / budget)),
    expectedDrawdown,
    pairCovariance,
  };
}

export const BATCH40_FORMULA_IDS: readonly string[] = ['antithetic_variates_drawdown_risk_filter'];

export function registerBatch40Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'antithetic_variates_drawdown_risk_filter',
    name: 'Antithetic Variates Expected Maximum Drawdown Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.8,
    evaluate: (context) => estimateAntitheticDrawdown(context)?.score ?? null,
  });
}
