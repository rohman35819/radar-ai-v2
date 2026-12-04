import type { FormulaContext, QuantFormulaEngine, TradePrint } from './quantEngine.ts';

const MIN_TRADES = 200;
const MIN_SIDE_TRADES = 30;
const MAX_TRADES = 2_000;
const MAX_AGE_MS = 180_000;
const MIN_SPAN_MS = 30_000;
const BETA_RATE_MULTIPLIERS = [0.25, 0.5, 1, 2, 4, 8] as const;
const BRANCHING_GRID = [0, 0.05, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9] as const;

interface HawkesFit {
  readonly logLikelihood: number;
  readonly baseline: number;
  readonly alpha: number;
  readonly beta: number;
  readonly branchingRatio: number;
  readonly terminalIntensity: number;
}

/** Reuse only the actual Binance aggregate-trade event stream; no candle proxy. */
function recentTrades(context: FormulaContext): readonly TradePrint[] | null {
  if (!context.trades || context.trades.length < MIN_TRADES ||
      !Number.isFinite(context.now)) return null;
  const trades = context.trades.slice(-MAX_TRADES);
  let previousId = Number.NEGATIVE_INFINITY;
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const trade of trades) {
    if (!Number.isFinite(trade.id) || !Number.isFinite(trade.timestamp) ||
        !Number.isFinite(trade.price) || !Number.isFinite(trade.quantity) ||
        !(trade.price > 0) || !(trade.quantity > 0) ||
        typeof trade.isBuyerMaker !== 'boolean' ||
        trade.id <= previousId || trade.timestamp < previousTimestamp ||
        trade.timestamp > context.now + 5_000) return null;
    previousId = trade.id;
    previousTimestamp = trade.timestamp;
  }
  const first = trades[0];
  const latest = trades[trades.length - 1];
  if (!first || !latest || context.now - latest.timestamp > MAX_AGE_MS ||
      latest.timestamp - first.timestamp < MIN_SPAN_MS) return null;
  return trades;
}

/**
 * Coarse-grid profile-likelihood fit for a univariate exponential Hawkes process:
 * lambda(t) = mu + alpha * sum(exp(-beta * (t-ti))), with alpha/beta < 1.
 * The grid estimator is a research approximation, not continuous MLE inference.
 */
function fitExponentialHawkes(events: readonly number[], horizon: number): HawkesFit | null {
  if (events.length < MIN_SIDE_TRADES || !Number.isFinite(horizon) || horizon <= 0) return null;
  const eventRate = events.length / horizon;
  if (!Number.isFinite(eventRate) || eventRate <= 0) return null;

  let best: HawkesFit | null = null;
  for (const multiplier of BETA_RATE_MULTIPLIERS) {
    const beta = eventRate * multiplier;
    if (!Number.isFinite(beta) || beta <= 0) continue;
    const excitationBefore: number[] = [];
    let state = 0;
    let previousTime = 0;
    let excitationIntegral = 0;
    for (const time of events) {
      if (!Number.isFinite(time) || time < previousTime || time > horizon) return null;
      state *= Math.exp(-beta * (time - previousTime));
      excitationBefore.push(state);
      state += 1;
      previousTime = time;
      excitationIntegral += 1 - Math.exp(-beta * (horizon - time));
    }

    for (const branchingRatio of BRANCHING_GRID) {
      const alpha = branchingRatio * beta;
      let baseline = eventRate;
      if (alpha > 0) {
        let low = 1e-12;
        let high = eventRate;
        for (let iteration = 0; iteration < 48; iteration += 1) {
          const middle = (low + high) / 2;
          let derivative = -horizon;
          for (const excitation of excitationBefore) {
            derivative += 1 / (middle + alpha * excitation);
          }
          if (derivative > 0) low = middle;
          else high = middle;
        }
        baseline = (low + high) / 2;
      }
      if (!Number.isFinite(baseline) || baseline <= 0) continue;
      let logLikelihood = -baseline * horizon - branchingRatio * excitationIntegral;
      for (const excitation of excitationBefore) {
        const intensity = baseline + alpha * excitation;
        if (!(intensity > 0) || !Number.isFinite(intensity)) {
          logLikelihood = Number.NEGATIVE_INFINITY;
          break;
        }
        logLikelihood += Math.log(intensity);
      }
      if (!Number.isFinite(logLikelihood)) continue;
      const terminalState = state * Math.exp(-beta * (horizon - previousTime));
      const terminalIntensity = baseline + alpha * terminalState;
      if (!Number.isFinite(terminalIntensity) || terminalIntensity <= 0) continue;
      if (!best || logLikelihood > best.logLikelihood) {
        best = { logLikelihood, baseline, alpha, beta, branchingRatio, terminalIntensity };
      }
    }
  }
  return best;
}

function hawkesTradeFlowSignal(context: FormulaContext): number | null {
  const trades = recentTrades(context);
  if (!trades) return null;
  const first = trades[0];
  if (!first) return null;
  const buyTimes: number[] = [];
  const sellTimes: number[] = [];
  for (const trade of trades) {
    const time = (trade.timestamp - first.timestamp) / 1_000;
    // Binance aggTrade m=true means seller was the aggressor.
    (trade.isBuyerMaker ? sellTimes : buyTimes).push(time);
  }
  if (buyTimes.length < MIN_SIDE_TRADES || sellTimes.length < MIN_SIDE_TRADES) return null;
  const horizon = (context.now - first.timestamp) / 1_000;
  const buyFit = fitExponentialHawkes(buyTimes, horizon);
  const sellFit = fitExponentialHawkes(sellTimes, horizon);
  if (!buyFit || !sellFit) return null;
  const intensityRatio = buyFit.terminalIntensity / sellFit.terminalIntensity;
  return Number.isFinite(intensityRatio) && intensityRatio > 0
    ? Math.max(-1, Math.min(1, Math.tanh(Math.log(intensityRatio))))
    : null;
}

export const BATCH35_FORMULA_IDS: readonly string[] = ['hawkes_trade_flow_signal'];

export function registerBatch35Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'hawkes_trade_flow_signal',
    name: 'Exponential Hawkes Aggressor-Flow Signal',
    category: 'simulation_greeks_risk',
    role: 'SIGNAL',
    weight: 0.65,
    evaluate: hawkesTradeFlowSignal,
  });
}
