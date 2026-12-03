import type { Candle, FormulaContext, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};
const MIN_RETURNS = 80;
const MIN_STATE_MASS = 8;
const MIN_VARIANCE = 1e-12;
const MAX_EM_ITERATIONS = 120;
const LOG_TWO_PI = Math.log(2 * Math.PI);

interface HmmParameters {
  readonly initial: [number, number];
  readonly transition: [[number, number], [number, number]];
  readonly means: [number, number];
  readonly variances: [number, number];
}

interface HmmPosterior {
  readonly logLikelihood: number;
  readonly gamma: [number, number][];
  readonly xi: [[number, number], [number, number]];
  readonly stateMass: [number, number];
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

function variance(values: readonly number[], average: number): number {
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length;
}

function logSumExp(left: number, right: number): number {
  const maximum = Math.max(left, right);
  if (!Number.isFinite(maximum)) return maximum;
  return maximum + Math.log(Math.exp(left - maximum) + Math.exp(right - maximum));
}

function logEmission(value: number, average: number, stateVariance: number): number {
  const safeVariance = Math.max(stateVariance, MIN_VARIANCE);
  return -0.5 * (LOG_TWO_PI + Math.log(safeVariance) + ((value - average) ** 2) / safeVariance);
}

function inferPosterior(values: readonly number[], parameters: HmmParameters): HmmPosterior | null {
  const count = values.length;
  const logA: [[number, number], [number, number]] = [
    [Math.log(parameters.transition[0][0]), Math.log(parameters.transition[0][1])],
    [Math.log(parameters.transition[1][0]), Math.log(parameters.transition[1][1])],
  ];
  const emissions: [number, number][] = values.map((value) => [
    logEmission(value, parameters.means[0], parameters.variances[0]),
    logEmission(value, parameters.means[1], parameters.variances[1]),
  ]);
  const alpha: [number, number][] = new Array(count);
  const firstEmission = emissions[0];
  if (!firstEmission) return null;
  alpha[0] = [
    Math.log(parameters.initial[0]) + firstEmission[0],
    Math.log(parameters.initial[1]) + firstEmission[1],
  ];
  for (let t = 1; t < count; t += 1) {
    const emission = emissions[t];
    const previous = alpha[t - 1];
    if (!emission || !previous) return null;
    alpha[t] = [
      emission[0] + logSumExp(previous[0] + logA[0][0], previous[1] + logA[1][0]),
      emission[1] + logSumExp(previous[0] + logA[0][1], previous[1] + logA[1][1]),
    ];
  }
  const lastAlpha = alpha[count - 1];
  if (!lastAlpha) return null;
  const logLikelihood = logSumExp(lastAlpha[0], lastAlpha[1]);
  if (!Number.isFinite(logLikelihood)) return null;

  const beta: [number, number][] = new Array(count);
  beta[count - 1] = [0, 0];
  for (let t = count - 2; t >= 0; t -= 1) {
    const nextEmission = emissions[t + 1];
    const nextBeta = beta[t + 1];
    if (!nextEmission || !nextBeta) return null;
    beta[t] = [
      logSumExp(logA[0][0] + nextEmission[0] + nextBeta[0], logA[0][1] + nextEmission[1] + nextBeta[1]),
      logSumExp(logA[1][0] + nextEmission[0] + nextBeta[0], logA[1][1] + nextEmission[1] + nextBeta[1]),
    ];
  }

  const gamma: [number, number][] = [];
  const stateMass: [number, number] = [0, 0];
  for (let t = 0; t < count; t += 1) {
    const a = alpha[t], b = beta[t];
    if (!a || !b) return null;
    const low = Math.exp(a[0] + b[0] - logLikelihood);
    const high = Math.exp(a[1] + b[1] - logLikelihood);
    const total = low + high;
    if (!Number.isFinite(total) || total <= 0) return null;
    const row: [number, number] = [low / total, high / total];
    gamma.push(row);
    stateMass[0] += row[0];
    stateMass[1] += row[1];
  }

  const xi: [[number, number], [number, number]] = [[0, 0], [0, 0]];
  for (let t = 0; t < count - 1; t += 1) {
    const a = alpha[t], nextEmission = emissions[t + 1], nextBeta = beta[t + 1];
    if (!a || !nextEmission || !nextBeta) return null;
    const terms = [
      a[0] + logA[0][0] + nextEmission[0] + nextBeta[0],
      a[0] + logA[0][1] + nextEmission[1] + nextBeta[1],
      a[1] + logA[1][0] + nextEmission[0] + nextBeta[0],
      a[1] + logA[1][1] + nextEmission[1] + nextBeta[1],
    ];
    const normalizer = terms.reduce((sum, value) => sum + Math.exp(value - logLikelihood), 0);
    if (!Number.isFinite(normalizer) || normalizer <= 0) return null;
    xi[0][0] += Math.exp(terms[0] - logLikelihood) / normalizer;
    xi[0][1] += Math.exp(terms[1] - logLikelihood) / normalizer;
    xi[1][0] += Math.exp(terms[2] - logLikelihood) / normalizer;
    xi[1][1] += Math.exp(terms[3] - logLikelihood) / normalizer;
  }
  return { logLikelihood, gamma, xi, stateMass };
}

/** Two-state Gaussian HMM fitted by deterministic Baum-Welch EM. */
function hiddenMarkovRegimeRiskFilter(context: FormulaContext): number | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  const values = strictLogReturns(context.candles, context.now, intervalMs);
  if (!values || values.some((value) => !Number.isFinite(value))) return null;
  const sortedByMagnitude = [...values].sort((a, b) => Math.abs(a) - Math.abs(b));
  const split = Math.floor(sortedByMagnitude.length / 2);
  const lowInitial = sortedByMagnitude.slice(0, split);
  const highInitial = sortedByMagnitude.slice(split);
  if (lowInitial.length < MIN_STATE_MASS || highInitial.length < MIN_STATE_MASS) return null;

  const lowMean = mean(lowInitial), highMean = mean(highInitial);
  const lowInitialVariance = variance(lowInitial, lowMean), initialHighVariance = variance(highInitial, highMean);
  if (!Number.isFinite(lowInitialVariance) || !Number.isFinite(initialHighVariance) ||
      lowInitialVariance <= MIN_VARIANCE || initialHighVariance <= MIN_VARIANCE) return null;

  let parameters: HmmParameters = {
    initial: [0.5, 0.5],
    transition: [[0.95, 0.05], [0.05, 0.95]],
    means: [lowMean, highMean],
    variances: [lowVariance, highVariance],
  };
  let previousLikelihood = Number.NEGATIVE_INFINITY;
  let posterior: HmmPosterior | null = null;

  for (let iteration = 0; iteration < MAX_EM_ITERATIONS; iteration += 1) {
    posterior = inferPosterior(values, parameters);
    if (!posterior) return null;
    const { gamma, xi, stateMass, logLikelihood } = posterior;
    if (stateMass.some((mass) => !Number.isFinite(mass) || mass < MIN_STATE_MASS)) return null;

    const initial: [number, number] = [gamma[0]?.[0] ?? 0.5, gamma[0]?.[1] ?? 0.5];
    const row0 = xi[0][0] + xi[0][1];
    const row1 = xi[1][0] + xi[1][1];
    if (!(row0 > 0) || !(row1 > 0)) return null;
    const transition: [[number, number], [number, number]] = [
      [xi[0][0] / row0, xi[0][1] / row0],
      [xi[1][0] / row1, xi[1][1] / row1],
    ];
    const means: [number, number] = [0, 0];
    for (let t = 0; t < values.length; t += 1) {
      const value = values[t], weight = gamma[t];
      if (value === undefined || !weight) return null;
      means[0] += weight[0] * value;
      means[1] += weight[1] * value;
    }
    means[0] /= stateMass[0];
    means[1] /= stateMass[1];
    const variances: [number, number] = [0, 0];
    for (let t = 0; t < values.length; t += 1) {
      const value = values[t], weight = gamma[t];
      if (value === undefined || !weight) return null;
      variances[0] += weight[0] * (value - means[0]) ** 2;
      variances[1] += weight[1] * (value - means[1]) ** 2;
    }
    variances[0] = Math.max(MIN_VARIANCE, variances[0] / stateMass[0]);
    variances[1] = Math.max(MIN_VARIANCE, variances[1] / stateMass[1]);
    if (variances.some((value) => !Number.isFinite(value))) return null;
    parameters = { initial, transition, means, variances };

    if (iteration > 0 && Math.abs(logLikelihood - previousLikelihood) <= 1e-8 * (1 + Math.abs(logLikelihood))) break;
    previousLikelihood = logLikelihood;
  }

  posterior = inferPosterior(values, parameters);
  if (!posterior) return null;
  const lowIndex = parameters.variances[0] <= parameters.variances[1] ? 0 : 1;
  const highIndex = 1 - lowIndex;
  const highVariance = parameters.variances[highIndex] ?? 0;
  const lowVarianceFinal = parameters.variances[lowIndex] ?? 0;
  if (!(highVariance > lowVarianceFinal * 1.05) || !Number.isFinite(highVariance)) return null;
  const latest = posterior.gamma[posterior.gamma.length - 1];
  if (!latest) return null;
  const highPosterior = latest[highIndex] ?? 0;
  const nextHighProbability =
    (latest[0] ?? 0) * (parameters.transition[0][highIndex] ?? 0) +
    (latest[1] ?? 0) * (parameters.transition[1][highIndex] ?? 0);
  if (!Number.isFinite(highPosterior) || !Number.isFinite(nextHighProbability)) return null;
  return Math.max(0, Math.min(1, 1 - nextHighProbability));
}

export const BATCH36_FORMULA_IDS: readonly string[] = ['hidden_markov_regime_risk_filter'];

export function registerBatch36Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'hidden_markov_regime_risk_filter',
    name: 'Two-State Gaussian Hidden Markov Regime Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.7,
    evaluate: hiddenMarkovRegimeRiskFilter,
  });
}
