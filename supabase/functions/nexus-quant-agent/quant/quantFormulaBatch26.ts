import type { FormulaContext, QuantFormulaEngine, TradePrint } from './quantEngine.ts';

interface BatchFormula {
  readonly id: string;
  readonly name: string;
  readonly weight: number;
  readonly evaluate: (context: FormulaContext) => number | null;
}

/** Same provenance contract as Batch 19: recent Binance aggregate trades only. */
function recentValidatedTrades(context: FormulaContext): readonly TradePrint[] | null {
  const trades = context.trades;
  if (!Number.isFinite(context.now) || !trades || trades.length < 61) return null;
  const selected = trades.slice(-2000);
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  let previousId = Number.NEGATIVE_INFINITY;
  for (const trade of selected) {
    if (!Number.isFinite(trade.id) || !Number.isFinite(trade.timestamp) ||
        !Number.isFinite(trade.price) || !Number.isFinite(trade.quantity) ||
        trade.id <= previousId || trade.timestamp < previousTimestamp ||
        trade.timestamp > context.now + 5_000 ||
        !(trade.price > 0) || !(trade.quantity > 0) ||
        typeof trade.isBuyerMaker !== 'boolean') return null;
    previousTimestamp = trade.timestamp;
    previousId = trade.id;
  }
  const latest = selected[selected.length - 1];
  if (!latest || context.now - latest.timestamp > 180_000) return null;
  return selected;
}

function realizedReturns(trades: readonly TradePrint[]): number[] | null {
  if (trades.length < 61) return null;
  const returns: number[] = [];
  for (let index = 1; index < trades.length; index += 1) {
    const previous = trades[index - 1];
    const current = trades[index];
    if (!previous || !current) return null;
    const value = Math.log(current.price / previous.price);
    if (!Number.isFinite(value)) return null;
    returns.push(value);
  }
  return returns.length >= 60 ? returns : null;
}

function realizedVariance(returns: readonly number[]): number {
  return returns.reduce((sum, value) => sum + value * value, 0);
}

/** Monotonic bounded safety score derived from trade-level realized variance. */
function realizedVarianceSafety(context: FormulaContext): number | null {
  const trades = recentValidatedTrades(context);
  const returns = trades ? realizedReturns(trades) : null;
  if (!returns) return null;
  const rv = realizedVariance(returns);
  if (!(rv > 1e-16) || !Number.isFinite(rv)) return null;
  return 1 / (1 + rv * 10_000);
}

/** Downside realized semivariance share; lower downside share means safer tape. */
function realizedSemivarianceSafety(context: FormulaContext): number | null {
  const trades = recentValidatedTrades(context);
  const returns = trades ? realizedReturns(trades) : null;
  if (!returns) return null;
  const rv = realizedVariance(returns);
  if (!(rv > 1e-16) || !Number.isFinite(rv)) return null;
  const downside = returns.reduce((sum, value) => sum + (value < 0 ? value * value : 0), 0);
  const share = downside / rv;
  return Number.isFinite(share) ? Math.max(0, Math.min(1, 1 - share)) : null;
}

/** Barndorff-Nielsen/Shephard bipower variation: diffusion share of realized variation. */
function bipowerVariationSafety(context: FormulaContext): number | null {
  const trades = recentValidatedTrades(context);
  const returns = trades ? realizedReturns(trades) : null;
  if (!returns || returns.length < 2) return null;
  const rv = realizedVariance(returns);
  if (!(rv > 1e-16) || !Number.isFinite(rv)) return null;
  let bipower = 0;
  for (let index = 1; index < returns.length; index += 1) {
    const previous = returns[index - 1];
    const current = returns[index];
    if (previous === undefined || current === undefined) return null;
    bipower += Math.abs(previous) * Math.abs(current);
  }
  bipower *= Math.PI / 2;
  if (!Number.isFinite(bipower) || bipower < 0) return null;
  return Math.max(0, Math.min(1, bipower / rv));
}

const BATCH26_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'realized_variance_trade_risk_filter',
    name: 'Trade-Level Realized Variance Safety Filter',
    weight: 0.9,
    evaluate: realizedVarianceSafety,
  },
  {
    id: 'realized_semivariance_trade_risk_filter',
    name: 'Trade-Level Downside Semivariance Safety Filter',
    weight: 0.9,
    evaluate: realizedSemivarianceSafety,
  },
  {
    id: 'bipower_variation_trade_risk_filter',
    name: 'Bipower Variation Diffusion-Share Filter',
    weight: 0.9,
    evaluate: bipowerVariationSafety,
  },
];

export const BATCH26_FORMULA_IDS: readonly string[] = BATCH26_FORMULAS.map((formula) => formula.id);

export function registerBatch26Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH26_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: 'RISK_FILTER',
      weight: formula.weight,
      evaluate: formula.evaluate,
    });
  }
}
