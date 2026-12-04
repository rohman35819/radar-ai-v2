import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

/**
 * Ryan Jones fixed-ratio progression translated into a bounded equity-risk
 * fraction. Delta must be explicitly configured; zero/default disables output.
 * This is not a contract count, notional size, or order instruction.
 */
function fixedRatioSizing(context: FormulaContext): number | null {
  const curve = context.equityCurve;
  const delta = context.config.fixedRatioDeltaUsd;
  const baseRiskFraction = context.config.riskBudgetFraction;
  const cap = context.config.kellyCap;
  if (!curve || curve.length < 2 || !Number.isFinite(context.now) ||
      !Number.isFinite(delta) || delta <= 0 ||
      !Number.isFinite(baseRiskFraction) || baseRiskFraction <= 0 ||
      !Number.isFinite(cap) || cap <= 0) return null;

  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const point of curve) {
    if (!Number.isFinite(point.timestamp) || point.timestamp <= previousTimestamp ||
        point.timestamp > context.now || !Number.isFinite(point.equity) || point.equity <= 0) return null;
    previousTimestamp = point.timestamp;
  }

  const initialEquity = curve[0]?.equity;
  const currentEquity = curve[curve.length - 1]?.equity;
  if (initialEquity === undefined || currentEquity === undefined) return null;
  const cumulativeProfit = currentEquity - initialEquity;
  if (!Number.isFinite(cumulativeProfit)) return null;
  if (cumulativeProfit <= 0) return 0;

  // Ryan Jones: N = floor((sqrt(1 + 8 * profit / delta) - 1) / 2).
  const contracts = Math.floor((Math.sqrt(1 + (8 * cumulativeProfit) / delta) - 1) / 2);
  if (!Number.isFinite(contracts) || contracts < 0) return null;
  return Math.max(0, Math.min(cap, contracts * baseRiskFraction));
}

export const BATCH28_FORMULA_IDS: readonly string[] = ['fixed_ratio_sizing'];

export function registerBatch28Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'fixed_ratio_sizing',
    name: 'Fixed Ratio Sizing (Ryan Jones)',
    category: 'simulation_greeks_risk',
    role: 'SIZING',
    weight: 0.7,
    evaluate: fixedRatioSizing,
  });
}
