import type { Candle, FormulaContext, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

/**
 * Batch 42 — two distinct SIZING evaluators from timestamp-aligned pair data.
 *
 * Both formulas consume only log returns of exact-time-aligned candles. They
 * emit dimensionless, non-directional hedge-ratio magnitudes in [0, 1] and
 * are aggregated by the separate SIZING path; they are never directional
 * alpha and are not a capital recommendation. Missing, duplicated, irregular,
 * future-dated, flat or degenerate peer data fails closed.
 */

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
const ROLLING_WINDOW = 60;
const EPSILON = 1e-12;
const BOUND = 1e6;

interface StrictSeries {
  readonly timestamps: readonly number[];
  readonly closes: readonly number[];
}

function strictSeries(candles: readonly Candle[], now: number, intervalMs: number): StrictSeries | null {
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

function logReturns(closes: readonly number[]): number[] | null {
  const result: number[] = [];
  for (let index = 1; index < closes.length; index += 1) {
    const previous = closes[index - 1];
    const current = closes[index];
    if (previous === undefined || current === undefined) return null;
    const value = Math.log(current / previous);
    if (!Number.isFinite(value)) return null;
    result.push(value);
  }
  return result.length >= MIN_RETURNS ? result : null;
}

function hasVariance(values: readonly number[]): boolean {
  if (values.length < 2) return false;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Number.isFinite(variance) && variance > EPSILON;
}

export interface AlignedPair {
  /** Log price levels, used by the cointegration-style TLS hedge ratio. */
  readonly targetPrices: number[];
  readonly peerPrices: number[];
  /** Log returns, used by the rolling beta hedge ratio. */
  readonly targetReturns: number[];
  readonly peerReturns: number[];
}

export function alignedPair(context: FormulaContext): AlignedPair | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  if (!Number.isFinite(intervalMs) || !Number.isFinite(context.now)) return null;
  const target = strictSeries(context.candles, context.now, intervalMs);
  if (!target) return null;
  const peerCandles = context.peerCandles && context.peerCandles[context.config.benchmarkSymbol];
  const peer = peerCandles ? strictSeries(peerCandles, context.now, intervalMs) : null;
  if (!peer || peer.timestamps.length !== target.timestamps.length ||
      peer.timestamps.some((timestamp, index) => timestamp !== target.timestamps[index])) return null;
  const targetReturns = logReturns(target.closes);
  const peerReturns = logReturns(peer.closes);
  if (!targetReturns || !peerReturns || !hasVariance(targetReturns) || !hasVariance(peerReturns)) return null;
  return {
    targetPrices: target.closes.map((close) => Math.log(close)),
    peerPrices: peer.closes.map((close) => Math.log(close)),
    targetReturns,
    peerReturns,
  };
}

/** Ordinary least-squares slope of target returns on peer returns. */
export function olsSlope(peer: readonly number[], target: readonly number[]): number | null {
  if (peer.length !== target.length || peer.length < 2) return null;
  const meanPeer = peer.reduce((sum, value) => sum + value, 0) / peer.length;
  const meanTarget = target.reduce((sum, value) => sum + value, 0) / target.length;
  let sxx = 0;
  let sxy = 0;
  for (let index = 0; index < peer.length; index += 1) {
    const dx = (peer[index] ?? Number.NaN) - meanPeer;
    const dy = (target[index] ?? Number.NaN) - meanTarget;
    sxx += dx * dx;
    sxy += dx * dy;
  }
  if (!(sxx > EPSILON) || !Number.isFinite(sxx) || !Number.isFinite(sxy)) return null;
  const slope = sxy / sxx;
  return Number.isFinite(slope) && Math.abs(slope) <= BOUND ? slope : null;
}

/**
 * Total least squares (orthogonal/Deming) slope in log-price units. Unlike
 * OLS it accounts for noise in both series, which is the stated distinction
 * from the existing OLS hedge-ratio evaluator. The closed-form eigen solution
 * is used with equal error variances; no p-value or causal claim is made.
 */
export function tlsSlope(peer: readonly number[], target: readonly number[]): number | null {
  if (peer.length !== target.length || peer.length < 2) return null;
  const meanPeer = peer.reduce((sum, value) => sum + value, 0) / peer.length;
  const meanTarget = target.reduce((sum, value) => sum + value, 0) / target.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let index = 0; index < peer.length; index += 1) {
    const dx = (peer[index] ?? Number.NaN) - meanPeer;
    const dy = (target[index] ?? Number.NaN) - meanTarget;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (!(sxx > EPSILON) || !(syy > EPSILON) || Math.abs(sxy) <= EPSILON) return null;
  if (![sxx, syy, sxy].every(Number.isFinite)) return null;
  const discriminant = (syy - sxx) ** 2 + 4 * sxy * sxy;
  if (!Number.isFinite(discriminant) || discriminant <= 0) return null;
  const slope = ((syy - sxx) + Math.sqrt(discriminant)) / (2 * sxy);
  if (!Number.isFinite(slope) || Math.abs(slope) > BOUND || Math.sign(slope) !== Math.sign(sxy)) return null;
  return slope;
}

/** Non-directional dimensionless magnitude: |beta| / (1 + |beta|). */
export function hedgeMagnitude(slope: number | null): number | null {
  if (slope === null || !Number.isFinite(slope)) return null;
  const magnitude = Math.abs(slope) / (1 + Math.abs(slope));
  return Number.isFinite(magnitude) ? Math.min(1, Math.max(0, magnitude)) : null;
}

function tlsEvaluate(context: FormulaContext): number | null {
  const pairs = alignedPair(context);
  if (!pairs) return null;
  return hedgeMagnitude(tlsSlope(pairs.peerPrices, pairs.targetPrices));
}

function rollingBetaEvaluate(context: FormulaContext): number | null {
  const pairs = alignedPair(context);
  if (!pairs) return null;
  const end = pairs.peerReturns.length;
  const start = end - ROLLING_WINDOW;
  if (start < 0) return null;
  const slope = olsSlope(pairs.peerReturns.slice(start, end), pairs.targetReturns.slice(start, end));
  return hedgeMagnitude(slope);
}

export const BATCH42_FORMULA_IDS: readonly string[] = [
  'total_least_squares_hedge_ratio_sizing',
  'rolling_beta_hedge_ratio_sizing',
];

export function registerBatch42Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'total_least_squares_hedge_ratio_sizing',
    name: 'Total Least Squares Hedge Ratio (SIZING)',
    category: 'mean_reversion_statarb',
    role: 'SIZING',
    weight: 0.7,
    evaluate: tlsEvaluate,
  });
  engine.registerFormula({
    id: 'rolling_beta_hedge_ratio_sizing',
    name: 'Rolling Beta Hedge Ratio (SIZING)',
    category: 'mean_reversion_statarb',
    role: 'SIZING',
    weight: 0.6,
    evaluate: rollingBetaEvaluate,
  });
}
