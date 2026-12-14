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
const MIN_RETURNS = 256;
const EPSILON = 1e-12;
const TAIL_Q = 0.1;

interface ReturnPanel {
  readonly timestamps: readonly number[];
  readonly assets: readonly (readonly number[])[];
}

function strictSeries(candles: readonly Candle[], now: number, intervalMs: number): {
  timestamps: number[];
  closes: number[];
} | null {
  if (!Array.isArray(candles) || candles.length < MIN_RETURNS + 1) return null;
  const timestamps: number[] = [];
  const closes: number[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const candle of candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previous ||
        candle.openTime > now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (timestamps.length > 0 && candle.openTime - previous !== intervalMs) return null;
    timestamps.push(candle.openTime);
    closes.push(candle.close);
    previous = candle.openTime;
  }
  return { timestamps, closes };
}

function toLogReturns(closes: readonly number[]): number[] | null {
  const result: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const before = closes[i - 1];
    const after = closes[i];
    if (before === undefined || after === undefined) return null;
    const value = Math.log(after / before);
    if (!Number.isFinite(value)) return null;
    result.push(value);
  }
  return result.length >= MIN_RETURNS ? result : null;
}

function hasNonZeroVariance(values: readonly number[]): boolean {
  if (values.length < 2) return false;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Number.isFinite(variance) && variance > EPSILON;
}

/** Exact timestamp panel; invalid peers are excluded, never index-joined. */
function alignedReturnPanel(context: FormulaContext, minimumAssets: number): ReturnPanel | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  if (!Number.isFinite(context.now) || !Number.isFinite(intervalMs)) return null;
  const target = strictSeries(context.candles, context.now, intervalMs);
  if (!target) return null;
  const targetReturns = toLogReturns(target.closes);
  if (!targetReturns || !hasNonZeroVariance(targetReturns)) return null;

  const assets: number[][] = [targetReturns];
  for (const candles of Object.values(context.peerCandles)) {
    const peer = strictSeries(candles, context.now, intervalMs);
    if (!peer || peer.timestamps.length !== target.timestamps.length ||
        peer.timestamps.some((timestamp, index) => timestamp !== target.timestamps[index])) continue;
    const returns = toLogReturns(peer.closes);
    if (returns && returns.length === targetReturns.length && hasNonZeroVariance(returns)) assets.push(returns);
  }
  return assets.length >= minimumAssets
    ? { timestamps: target.timestamps, assets }
    : null;
}

/**
 * Ledoit-Wolf shrinkage intensity for the scaled-identity target mu*I.
 * Returns a bounded covariance-reliability score: 1 - shrinkage intensity.
 */
function ledoitWolfReliability(panel: ReturnPanel): number | null {
  const n = panel.assets[0]?.length ?? 0;
  const p = panel.assets.length;
  if (p < 3 || n < MIN_RETURNS || n <= p) return null;

  const means = panel.assets.map((series) => series.reduce((sum, value) => sum + value, 0) / n);
  const centered = panel.assets.map((series, index) => series.map((value) => value - (means[index] ?? 0)));
  const covariance = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const fourthMoments = Array.from({ length: p }, () => new Array<number>(p).fill(0));

  for (let i = 0; i < p; i += 1) {
    for (let j = 0; j < p; j += 1) {
      let cross = 0;
      let fourth = 0;
      const left = centered[i];
      const right = centered[j];
      if (!left || !right) return null;
      for (let t = 0; t < n; t += 1) {
        const x = left[t];
        const y = right[t];
        if (x === undefined || y === undefined) return null;
        cross += x * y;
        fourth += x * x * y * y;
      }
      covariance[i]![j] = cross / n;
      fourthMoments[i]![j] = fourth / n;
    }
  }

  const variances = covariance.map((row, index) => row[index] ?? 0);
  if (variances.some((value) => !Number.isFinite(value) || value <= EPSILON)) return null;
  const mu = variances.reduce((sum, value) => sum + value, 0) / p;
  let delta = 0;
  let beta = 0;
  for (let i = 0; i < p; i += 1) {
    for (let j = 0; j < p; j += 1) {
      const sample = covariance[i]?.[j] ?? Number.NaN;
      const target = i === j ? mu : 0;
      const moment = fourthMoments[i]?.[j] ?? Number.NaN;
      if (!Number.isFinite(sample) || !Number.isFinite(moment)) return null;
      delta += (sample - target) ** 2;
      beta += Math.max(0, moment - sample ** 2) / n;
    }
  }
  if (delta <= EPSILON) return 1;
  const shrinkage = Math.max(0, Math.min(1, beta / delta));
  return Math.max(0, Math.min(1, 1 - shrinkage));
}

function empiricalQuantile(values: readonly number[], probability: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.floor(probability * (sorted.length - 1))));
  return sorted[index] ?? null;
}

/** Smoothed empirical lower/upper tail-dependence coefficient for a pair. */
function pairTailDependence(left: readonly number[], right: readonly number[]): number | null {
  if (left.length !== right.length || left.length < MIN_RETURNS) return null;
  const leftLow = empiricalQuantile(left, TAIL_Q);
  const rightLow = empiricalQuantile(right, TAIL_Q);
  const leftHigh = empiricalQuantile(left, 1 - TAIL_Q);
  const rightHigh = empiricalQuantile(right, 1 - TAIL_Q);
  if (leftLow === null || rightLow === null || leftHigh === null || rightHigh === null) return null;

  let lowerJoint = 0;
  let upperJoint = 0;
  for (let i = 0; i < left.length; i += 1) {
    const x = left[i];
    const y = right[i];
    if (x === undefined || y === undefined) return null;
    if (x <= leftLow && y <= rightLow) lowerJoint += 1;
    if (x >= leftHigh && y >= rightHigh) upperJoint += 1;
  }
  const smoothProbability = (count: number) => (count + 0.5) / (left.length + 1);
  const lower = Math.max(0, Math.min(1, smoothProbability(lowerJoint) / TAIL_Q));
  const upper = Math.max(0, Math.min(1, smoothProbability(upperJoint) / TAIL_Q));
  return Math.max(lower, upper);
}

function copulaTailRiskFilter(context: FormulaContext): number | null {
  const panel = alignedReturnPanel(context, 2);
  if (!panel) return null;
  const target = panel.assets[0];
  if (!target) return null;
  const coefficients: number[] = [];
  for (const peer of panel.assets.slice(1)) {
    const dependence = pairTailDependence(target, peer);
    if (dependence !== null && Number.isFinite(dependence)) coefficients.push(dependence);
  }
  if (coefficients.length === 0) return null;
  const averageWorstTail = coefficients.reduce((sum, value) => sum + value, 0) / coefficients.length;
  return Math.max(0, Math.min(1, 1 - averageWorstTail));
}

export const BATCH33_FORMULA_IDS: readonly string[] = [
  'ledoit_wolf_covariance_reliability_filter',
  'copula_tail_dependence_risk_filter',
];

export function registerBatch33Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'ledoit_wolf_covariance_reliability_filter',
    name: 'Ledoit-Wolf Covariance Reliability',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.55,
    evaluate: (context) => {
      const panel = alignedReturnPanel(context, 3);
      return panel ? ledoitWolfReliability(panel) : null;
    },
  });
  engine.registerFormula({
    id: 'copula_tail_dependence_risk_filter',
    name: 'Empirical Copula Tail Dependence',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.65,
    evaluate: copulaTailRiskFilter,
  });
}
