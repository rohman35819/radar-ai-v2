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
const PATH_COUNT = 2048;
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
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  const deviation = Math.sqrt(variance);
  if (!Number.isFinite(average) || !Number.isFinite(deviation) || deviation <= 1e-10) return null;
  return { mean: average, deviation };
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

function quantile(values: readonly number[], probability: number): number | null {
  if (!values.length || !Number.isFinite(probability) || probability < 0 || probability > 1) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(probability * sorted.length) - 1));
  const value = sorted[index];
  return value !== undefined && Number.isFinite(value) ? value : null;
}

/**
 * Path-dependent Monte Carlo maximum-drawdown filter.
 * The model is a 24-bar Gaussian log-return process fit to the latest 250
 * observed returns. It is not a one-period VaR estimator and does not model
 * volatility clustering, jumps, fees, funding or liquidity.
 */
function monteCarloPathRiskFilter(context: FormulaContext): number | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  const returns = strictLogReturns(context.candles, context.now, intervalMs);
  if (!returns) return null;
  const moments = sampleMoments(returns);
  if (!moments || !Number.isFinite(context.config.seed)) return null;

  const random = seededUniform((context.config.seed ^ 0x4d435054) >>> 0);
  const maximumDrawdowns: number[] = [];
  for (let path = 0; path < PATH_COUNT; path += 1) {
    let cumulativeLogReturn = 0;
    let runningPeak = 0;
    let maximumDrawdown = 0;
    for (let step = 0; step < HORIZON_BARS; step += 1) {
      cumulativeLogReturn += moments.mean + moments.deviation * seededNormal(random);
      if (!Number.isFinite(cumulativeLogReturn)) return null;
      runningPeak = Math.max(runningPeak, cumulativeLogReturn);
      maximumDrawdown = Math.max(maximumDrawdown, runningPeak - cumulativeLogReturn);
    }
    if (!Number.isFinite(maximumDrawdown)) return null;
    maximumDrawdowns.push(maximumDrawdown);
  }

  const p95MaximumDrawdown = quantile(maximumDrawdowns, 0.95);
  const threeSigmaBudget = 3 * moments.deviation * Math.sqrt(HORIZON_BARS);
  if (p95MaximumDrawdown === null || !Number.isFinite(threeSigmaBudget) || threeSigmaBudget <= 0) return null;
  return Math.max(0, Math.min(1, 1 - p95MaximumDrawdown / threeSigmaBudget));
}

export const BATCH39_FORMULA_IDS: readonly string[] = ['monte_carlo_path_risk_filter'];

export function registerBatch39Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'monte_carlo_path_risk_filter',
    name: 'Monte Carlo 24-Bar Maximum Drawdown Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.85,
    evaluate: monteCarloPathRiskFilter,
  });
}
