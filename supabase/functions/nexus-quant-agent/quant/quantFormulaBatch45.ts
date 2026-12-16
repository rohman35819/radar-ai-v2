import type { Candle, FormulaContext, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

/**
 * Batch45 — bivariate/multivariate DCC(1,1)-GARCH conditional correlation risk.
 *
 * Each asset receives a deterministic constrained-grid GARCH(1,1) QMLE fit;
 * standardized residuals then feed a two-step DCC(1,1) profile-QMLE grid.
 * The output is one minus mean absolute latest conditional correlation across
 * available asset pairs (1 = lower correlation risk, 0 = higher). It is a risk-approval diagnostic, not a direction, p-value,
 * portfolio VaR, or calibrated trading limit. Missing/misaligned/flat inputs
 * fail closed; no OHLCV proxy is substituted for another asset's history.
 */
const MIN_RETURNS = 100;
const MAX_RETURNS = 250;
const MAX_ASSETS = 8;
const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
  W1: 7 * 24 * 60 * 60_000,
};

function finiteSeries(values: readonly number[]): boolean {
  return values.length > 0 && values.every((value) => Number.isFinite(value));
}

function mean(values: readonly number[]): number {
  return values.length > 0
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;
}

function alignedAssetReturns(ctx: FormulaContext): number[][] | null {
  const interval = TIMEFRAME_MS[ctx.timeframe];
  if (!Number.isFinite(interval) || !Number.isFinite(ctx.now)) return null;

  const sources: Array<{ symbol: string; candles: readonly Candle[] }> = [];
  const seen = new Set<string>();
  const add = (symbol: string, candles: readonly Candle[]): void => {
    if (!symbol || seen.has(symbol) || candles.length === 0) return;
    seen.add(symbol);
    sources.push({ symbol, candles });
  };
  add(ctx.symbol, ctx.candles);
  if (ctx.config.benchmarkSymbol !== ctx.symbol) {
    add(ctx.config.benchmarkSymbol, ctx.benchmarkCandles);
  }
  for (const [symbol, candles] of Object.entries(ctx.peerCandles).sort(([a], [b]) => a.localeCompare(b))) {
    add(symbol, candles);
  }
  if (sources.length < 2 || sources.length > MAX_ASSETS) return null;

  const maps: Map<number, number>[] = [];
  for (const source of sources) {
    const values = new Map<number, number>();
    for (const candle of source.candles) {
      if (!Number.isSafeInteger(candle.openTime) || !Number.isFinite(candle.close)
        || !(candle.close > 0) || candle.openTime > ctx.now
        || values.has(candle.openTime)) return null;
      if (candle.openTime + interval > ctx.now) continue;
      values.set(candle.openTime, candle.close);
    }
    maps.push(values);
  }

  const first = maps[0];
  if (!first) return null;
  const commonTimes = [...first.keys()]
    .filter((timestamp) => maps.every((values) => values.has(timestamp)))
    .sort((a, b) => a - b)
    .slice(-(MAX_RETURNS + 1));
  if (commonTimes.length < MIN_RETURNS + 1) return null;
  for (let index = 1; index < commonTimes.length; index += 1) {
    if (commonTimes[index]! - commonTimes[index - 1]! !== interval) return null;
  }

  const returns = maps.map((values) => {
    const series: number[] = [];
    for (let index = 1; index < commonTimes.length; index += 1) {
      const previous = values.get(commonTimes[index - 1]!);
      const current = values.get(commonTimes[index]!);
      if (previous === undefined || current === undefined || !(previous > 0) || !(current > 0)) return [];
      series.push(Math.log(current / previous));
    }
    return series;
  });
  if (returns.some((series) => series.length < MIN_RETURNS || !finiteSeries(series))) return null;
  return returns;
}

/** Deterministic constrained profile-QMLE for a zero-mean GARCH(1,1) residual variance. */
function fitGarchStandardized(returns: readonly number[]): number[] | null {
  if (returns.length < MIN_RETURNS || !finiteSeries(returns)) return null;
  const average = mean(returns);
  const residuals = returns.map((value) => value - average);
  const unconditionalVariance = mean(residuals.map((value) => value * value));
  if (!(unconditionalVariance > 1e-12) || !Number.isFinite(unconditionalVariance)) return null;

  let bestLoss = Number.POSITIVE_INFINITY;
  let bestStandardized: number[] | null = null;
  for (let alpha = 0.02; alpha <= 0.200001; alpha += 0.02) {
    for (let beta = 0.70; beta <= 0.960001; beta += 0.02) {
      if (alpha + beta >= 0.995) continue;
      const omega = unconditionalVariance * (1 - alpha - beta);
      const conditionalVariance = new Array<number>(residuals.length).fill(unconditionalVariance);
      let loss = 0;
      let valid = true;
      for (let index = 1; index < residuals.length; index += 1) {
        const previous = residuals[index - 1]!;
        conditionalVariance[index] = omega
          + alpha * previous * previous
          + beta * conditionalVariance[index - 1]!;
        const variance = conditionalVariance[index]!;
        if (!(variance > 1e-14) || !Number.isFinite(variance)) {
          valid = false;
          break;
        }
        const residual = residuals[index]!;
        loss += Math.log(variance) + (residual * residual) / variance;
      }
      if (!valid || !Number.isFinite(loss) || loss >= bestLoss) continue;
      const standardized = residuals.map((value, index) =>
        value / Math.sqrt(conditionalVariance[index]!));
      const standardizedMean = mean(standardized);
      bestLoss = loss;
      bestStandardized = standardized.map((value) => value - standardizedMean);
    }
  }
  return bestStandardized && finiteSeries(bestStandardized) ? bestStandardized : null;
}

/** Two-step DCC(1,1) profile-QMLE; returns the latest conditional correlation. */
function fitDccLatestCorrelation(left: readonly number[], right: readonly number[]): number | null {
  if (left.length !== right.length || left.length < MIN_RETURNS
    || !finiteSeries(left) || !finiteSeries(right)) return null;
  const qBar11 = mean(left.map((value) => value * value));
  const qBar22 = mean(right.map((value) => value * value));
  const qBar12 = mean(left.map((value, index) => value * right[index]!));
  if (!(qBar11 > 1e-12) || !(qBar22 > 1e-12)) return null;

  let bestLoss = Number.POSITIVE_INFINITY;
  let bestCorrelation: number | null = null;
  for (let alpha = 0.02; alpha <= 0.200001; alpha += 0.02) {
    for (let beta = 0.70; beta <= 0.960001; beta += 0.02) {
      if (alpha + beta >= 0.995) continue;
      let q11 = qBar11;
      let q22 = qBar22;
      let q12 = qBar12;
      let loss = 0;
      let latestCorrelation = 0;
      let valid = true;
      for (let index = 1; index < left.length; index += 1) {
        const previousLeft = left[index - 1]!;
        const previousRight = right[index - 1]!;
        const persistence = 1 - alpha - beta;
        q11 = persistence * qBar11 + alpha * previousLeft * previousLeft + beta * q11;
        q22 = persistence * qBar22 + alpha * previousRight * previousRight + beta * q22;
        q12 = persistence * qBar12 + alpha * previousLeft * previousRight + beta * q12;
        if (!(q11 > 0) || !(q22 > 0) || !Number.isFinite(q12)) {
          valid = false;
          break;
        }
        latestCorrelation = q12 / Math.sqrt(q11 * q22);
        if (!Number.isFinite(latestCorrelation) || Math.abs(latestCorrelation) >= 0.999999) {
          valid = false;
          break;
        }
        const determinant = 1 - latestCorrelation * latestCorrelation;
        const x = left[index]!;
        const y = right[index]!;
        const quadratic = (x * x - 2 * latestCorrelation * x * y + y * y) / determinant;
        loss += Math.log(determinant) + quadratic;
      }
      if (valid && Number.isFinite(loss) && loss < bestLoss) {
        bestLoss = loss;
        bestCorrelation = latestCorrelation;
      }
    }
  }
  return bestCorrelation;
}

export function dccGarchCorrelationRisk(ctx: FormulaContext): number | null {
  const assets = alignedAssetReturns(ctx);
  if (!assets || assets.length < 2) return null;
  const residuals: number[][] = [];
  for (const returns of assets) {
    const standardized = fitGarchStandardized(returns);
    if (!standardized) return null;
    residuals.push(standardized);
  }
  const pairScores: number[] = [];
  for (let left = 0; left < residuals.length; left += 1) {
    for (let right = left + 1; right < residuals.length; right += 1) {
      const correlation = fitDccLatestCorrelation(residuals[left]!, residuals[right]!);
      if (correlation !== null) pairScores.push(Math.abs(correlation));
    }
  }
  if (pairScores.length === 0 || !finiteSeries(pairScores)) return null;
  return Math.min(1, Math.max(0, 1 - mean(pairScores)));
}

export const BATCH45_FORMULA_IDS: readonly string[] = ['dcc_garch_correlation_risk_filter'];

export function registerBatch45Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: BATCH45_FORMULA_IDS[0]!,
    name: 'Dynamic Conditional Correlation GARCH(1,1) Risk',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.85,
    evaluate: dccGarchCorrelationRisk,
  });
}
