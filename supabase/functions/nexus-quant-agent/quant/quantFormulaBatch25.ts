import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

type FormulaRole = 'SIGNAL' | 'SIZING';

interface BatchFormula {
  readonly id: string;
  readonly name: string;
  readonly role: FormulaRole;
  readonly weight: number;
  readonly evaluate: (context: FormulaContext) => number | null;
}

function mean(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function sampleVariance(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const average = mean(values);
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
}

/** Strict OHLCV return contract: no gaps, duplicate bars, future candles or invalid prices. */
function validatedReturns(context: FormulaContext): number[] | null {
  if (!Number.isFinite(context.now) || context.candles.length < 61) return null;
  const returns: number[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;
  let previousClose: number | null = null;
  let interval: number | null = null;

  for (const candle of context.candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previousTime ||
        candle.openTime > context.now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (previousTime !== Number.NEGATIVE_INFINITY) {
      const delta = candle.openTime - previousTime;
      if (!(delta > 0)) return null;
      if (interval === null) interval = delta;
      else if (delta !== interval) return null;
    }
    if (previousClose !== null) {
      const value = Math.log(candle.close / previousClose);
      if (!Number.isFinite(value)) return null;
      returns.push(value);
    }
    previousTime = candle.openTime;
    previousClose = candle.close;
  }
  return returns.length >= 60 ? returns : null;
}

/**
 * GBM conditional log-return forecast under constant drift/volatility.
 * This is a bounded research signal, not a claim that crypto returns are GBM.
 */
function geometricBrownianSignal(context: FormulaContext): number | null {
  const returns = validatedReturns(context);
  const horizon = context.config.monteCarloHorizonBars;
  if (!returns || !Number.isInteger(horizon) || horizon < 1 || horizon > 10_000) return null;
  const variance = sampleVariance(returns);
  const volatility = Math.sqrt(variance);
  if (!(volatility > 1e-10) || !Number.isFinite(variance)) return null;

  // For dS/S = mu dt + sigma dW, log drift is mu - sigma²/2.
  const logDriftPerBar = mean(returns) - variance / 2;
  const expectedLogReturn = logDriftPerBar * horizon;
  const horizonVolatility = volatility * Math.sqrt(horizon);
  const standardizedForecast = expectedLogReturn / horizonVolatility;
  return Number.isFinite(standardizedForecast) ? Math.tanh(standardizedForecast) : null;
}

/** Fixed-fractional risk budget: a configured equity-risk fraction, never a notional order. */
function fixedFractionalBudget(context: FormulaContext): number | null {
  const budget = context.config.riskBudgetFraction;
  const cap = context.config.kellyCap;
  if (!Number.isFinite(budget) || !Number.isFinite(cap) || budget <= 0 || cap <= 0 || budget > 1) return null;
  return Math.min(budget, cap);
}

const BATCH25_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'geometric_brownian_motion_signal',
    name: 'Geometric Brownian Motion Drift Signal',
    role: 'SIGNAL',
    weight: 0.6,
    evaluate: geometricBrownianSignal,
  },
  {
    id: 'fixed_fractional_sizing',
    name: 'Fixed Fractional Equity Risk Budget',
    role: 'SIZING',
    weight: 0.7,
    evaluate: fixedFractionalBudget,
  },
];

export const BATCH25_FORMULA_IDS: readonly string[] = BATCH25_FORMULAS.map((formula) => formula.id);

export function registerBatch25Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH25_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
    });
  }
}
