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
const MIN_RETURNS = 80;
const MIN_STATE_MASS = 10;
const MIN_TRANSITIONS_PER_STATE = 8;
const LOG_ABS_EPSILON = 1e-12;
const VARIANCE_FLOOR = 1e-6;

interface GaussianHmmFit {
  readonly means: [number, number];
  readonly variances: [number, number];
  readonly transition: [[number, number], [number, number]];
  readonly initial: [number, number];
  readonly centers: [number, number];
  readonly counts: [number, number];
}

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
  return returns.length >= MIN_RETURNS ? returns : null;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function logSumExp(left: number, right: number): number {
  const maximum = Math.max(left, right);
  if (!Number.isFinite(maximum)) return maximum;
  return maximum + Math.log(Math.exp(left - maximum) + Math.exp(right - maximum));
}

function logGaussian(value: number, average: number, variance: number): number {
  const safeVariance = Math.max(variance, VARIANCE_FLOOR);
  return -0.5 * (Math.log(2 * Math.PI * safeVariance) + ((value - average) ** 2) / safeVariance);
}

/**
 * Deterministic hard-EM initialization for a two-state Gaussian HMM over
 * log-absolute returns. Transition and emission parameters are estimated
 * from inferred state assignments; the final posterior uses the HMM forward
 * recursion. This is not Baum-Welch soft-EM.
 */
function fitGaussianHmm(observations: readonly number[]): GaussianHmmFit | null {
  if (observations.length < MIN_RETURNS || observations.some((value) => !Number.isFinite(value))) return null;
  const sorted = [...observations].sort((a, b) => a - b);
  const lowSeed = sorted[Math.floor(sorted.length * 0.25)];
  const highSeed = sorted[Math.floor(sorted.length * 0.75)];
  if (lowSeed === undefined || highSeed === undefined || highSeed - lowSeed < 1e-6) return null;

  let centers: [number, number] = [lowSeed, highSeed];
  let labels: Array<0 | 1> = [];
  for (let iteration = 0; iteration < 100; iteration += 1) {
    labels = observations.map((value): 0 | 1 =>
      Math.abs(value - centers[0]) <= Math.abs(value - centers[1]) ? 0 : 1);
    const groups: [number[], number[]] = [[], []];
    for (let index = 0; index < observations.length; index += 1) {
      const label = labels[index];
      const value = observations[index];
      if (label === undefined || value === undefined) return null;
      const group = groups[label];
      if (!group) return null;
      group.push(value);
    }
    if (groups[0].length < MIN_STATE_MASS || groups[1].length < MIN_STATE_MASS) return null;
    const nextCenters: [number, number] = [mean(groups[0]), mean(groups[1])];
    const change = Math.max(Math.abs(nextCenters[0] - centers[0]), Math.abs(nextCenters[1] - centers[1]));
    centers = nextCenters;
    if (change <= 1e-10) break;
  }

  labels = observations.map((value): 0 | 1 =>
    Math.abs(value - centers[0]) <= Math.abs(value - centers[1]) ? 0 : 1);
  const groups: [number[], number[]] = [[], []];
  const counts: [number, number] = [0, 0];
  for (let index = 0; index < observations.length; index += 1) {
    const label = labels[index];
    const value = observations[index];
    if (label === undefined || value === undefined) return null;
    const group = groups[label];
    const count = counts[label];
    if (!group || count === undefined) return null;
    group.push(value);
    counts[label] = count + 1;
  }
  if (counts[0] < MIN_STATE_MASS || counts[1] < MIN_STATE_MASS) return null;

  const means: [number, number] = [mean(groups[0]), mean(groups[1])];
  const populationVariance = (values: readonly number[], average: number): number =>
    values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length;
  const variances: [number, number] = [
    Math.max(VARIANCE_FLOOR, populationVariance(groups[0], means[0])),
    Math.max(VARIANCE_FLOOR, populationVariance(groups[1], means[1])),
  ];
  const lowState: 0 | 1 = centers[0] <= centers[1] ? 0 : 1;
  const highState: 0 | 1 = lowState === 0 ? 1 : 0;
  const lowVariance = lowState === 0 ? variances[0] : variances[1];
  const highVariance = highState === 0 ? variances[0] : variances[1];
  const lowCenter = lowState === 0 ? centers[0] : centers[1];
  const highCenter = highState === 0 ? centers[0] : centers[1];
  if (lowVariance === undefined || highVariance === undefined ||
      lowCenter === undefined || highCenter === undefined || highCenter - lowCenter < 1e-6) return null;

  const transitions: [[number, number], [number, number]] = [[0, 0], [0, 0]];
  for (let index = 1; index < labels.length; index += 1) {
    const previous = labels[index - 1];
    const current = labels[index];
    if (previous === undefined || current === undefined) return null;
    const row = previous === 0 ? transitions[0] : previous === 1 ? transitions[1] : null;
    if (!row || (current !== 0 && current !== 1)) return null;
    const count = current === 0 ? row[0] : row[1];
    if (count === undefined) return null;
    if (current === 0) row[0] = count + 1;
    else row[1] = count + 1;
  }
  const outgoing: [number, number] = [
    transitions[0][0] + transitions[0][1],
    transitions[1][0] + transitions[1][1],
  ];
  if (outgoing[0] < MIN_TRANSITIONS_PER_STATE || outgoing[1] < MIN_TRANSITIONS_PER_STATE) return null;

  const transition: [[number, number], [number, number]] = [
    [(transitions[0][0] + 1) / (outgoing[0] + 2), (transitions[0][1] + 1) / (outgoing[0] + 2)],
    [(transitions[1][0] + 1) / (outgoing[1] + 2), (transitions[1][1] + 1) / (outgoing[1] + 2)],
  ];
  const initial: [number, number] = [
    (counts[0] + 1) / (observations.length + 2),
    (counts[1] + 1) / (observations.length + 2),
  ];
  return { means, variances, transition, initial, centers, counts };
}

function hiddenMarkovRegimeRiskFilter(context: FormulaContext): number | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  const returns = strictLogReturns(context.candles, context.now, intervalMs);
  if (!returns) return null;
  const observations = returns.map((value) => Math.log(Math.abs(value) + LOG_ABS_EPSILON));
  const fit = fitGaussianHmm(observations);
  if (!fit) return null;

  const lowState: 0 | 1 = fit.centers[0] <= fit.centers[1] ? 0 : 1;
  const highState: 0 | 1 = lowState === 0 ? 1 : 0;
  let logAlpha: [number, number] = [
    Math.log(fit.initial[0]) + logGaussian(observations[0] ?? 0, fit.means[0], fit.variances[0]),
    Math.log(fit.initial[1]) + logGaussian(observations[0] ?? 0, fit.means[1], fit.variances[1]),
  ];
  let normalizer = logSumExp(logAlpha[0], logAlpha[1]);
  if (!Number.isFinite(normalizer)) return null;
  logAlpha = [logAlpha[0] - normalizer, logAlpha[1] - normalizer];

  for (let index = 1; index < observations.length; index += 1) {
    const observation = observations[index];
    if (observation === undefined) return null;
    const predictedLow = logSumExp(
      logAlpha[0] + Math.log(fit.transition[0][0]),
      logAlpha[1] + Math.log(fit.transition[1][0]),
    );
    const predictedHigh = logSumExp(
      logAlpha[0] + Math.log(fit.transition[0][1]),
      logAlpha[1] + Math.log(fit.transition[1][1]),
    );
    const next: [number, number] = [
      predictedLow + logGaussian(observation, fit.means[0], fit.variances[0]),
      predictedHigh + logGaussian(observation, fit.means[1], fit.variances[1]),
    ];
    normalizer = logSumExp(next[0], next[1]);
    if (!Number.isFinite(normalizer)) return null;
    logAlpha = [next[0] - normalizer, next[1] - normalizer];
  }

  const logPosteriorLow = logAlpha[0];
  const logPosteriorHigh = logAlpha[1];
  if (logPosteriorLow === undefined || logPosteriorHigh === undefined) return null;
  const posteriorLow = Math.exp(logPosteriorLow);
  const posteriorHigh = Math.exp(logPosteriorHigh);
  const lowToHigh = highState === 0 ? fit.transition[0][0] : fit.transition[0][1];
  const highToHigh = highState === 0 ? fit.transition[1][0] : fit.transition[1][1];
  const nextHighProbability = posteriorLow * lowToHigh + posteriorHigh * highToHigh;
  if (!Number.isFinite(nextHighProbability)) return null;
  return Math.max(0, Math.min(1, 1 - nextHighProbability));
}

export const BATCH37_FORMULA_IDS: readonly string[] = ['hidden_markov_regime_risk_filter'];

export function registerBatch37Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'hidden_markov_regime_risk_filter',
    name: 'Two-State Gaussian Hidden Markov Regime Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.7,
    evaluate: hiddenMarkovRegimeRiskFilter,
  });
}
