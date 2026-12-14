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
const VOL_WINDOW = 20;
const MIN_TRANSITIONS_PER_STATE = 8;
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
  return returns.length >= MIN_RETURNS ? returns : null;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sampleVolatility(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const average = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Number.isFinite(variance) && variance >= 0 ? Math.sqrt(variance) : null;
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (values.length % 2) return upper ?? null;
  return lower === undefined || upper === undefined ? null : (lower + upper) / 2;
}

/**
 * Observable two-state Markov volatility regime model. The hidden-state
 * Hamilton/HMM extension is intentionally a separate catalogue row.
 */
function markovRegimeSwitchingRiskFilter(context: FormulaContext): number | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  const returns = strictLogReturns(context.candles, context.now, intervalMs);
  if (!returns) return null;

  const volatility: number[] = [];
  for (let end = VOL_WINDOW; end <= returns.length; end += 1) {
    const value = sampleVolatility(returns.slice(end - VOL_WINDOW, end));
    if (value === null) return null;
    volatility.push(value);
  }
  const threshold = median(volatility);
  if (threshold === null || !Number.isFinite(threshold) || threshold <= EPSILON) return null;
  const states = volatility.map((value) => (value >= threshold ? 1 : 0));
  if (states.length < 2) return null;

  const stateCounts: [number, number] = [0, 0];
  const transitionCounts: [[number, number], [number, number]] = [[0, 0], [0, 0]];
  for (const state of states) stateCounts[state] += 1;
  for (let index = 1; index < states.length; index += 1) {
    const previous = states[index - 1];
    const current = states[index];
    if (previous === undefined || current === undefined) return null;
    transitionCounts[previous][current] += 1;
  }

  const lowTransitions = transitionCounts[0][0] + transitionCounts[0][1];
  const highTransitions = transitionCounts[1][0] + transitionCounts[1][1];
  if (stateCounts[0] < MIN_TRANSITIONS_PER_STATE ||
      stateCounts[1] < MIN_TRANSITIONS_PER_STATE ||
      lowTransitions < MIN_TRANSITIONS_PER_STATE ||
      highTransitions < MIN_TRANSITIONS_PER_STATE) return null;

  // Beta(1,1) smoothing avoids zero/one transition probabilities in short samples.
  const highGivenLow = (transitionCounts[0][1] + 1) / (lowTransitions + 2);
  const highGivenHigh = (transitionCounts[1][1] + 1) / (highTransitions + 2);
  const currentState = states[states.length - 1];
  if (currentState === undefined) return null;
  const probabilityHighNext = currentState === 1 ? highGivenHigh : highGivenLow;
  return Number.isFinite(probabilityHighNext)
    ? Math.max(0, Math.min(1, 1 - probabilityHighNext))
    : null;
}

export const BATCH36_FORMULA_IDS: readonly string[] = ['markov_regime_switching_risk_filter'];

export function registerBatch36Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'markov_regime_switching_risk_filter',
    name: 'Observed Two-State Markov Volatility Regime Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.7,
    evaluate: markovRegimeSwitchingRiskFilter,
  });
}
