import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

/**
 * Constant Proportion Portfolio Insurance allocation from strategy equity.
 * Requires explicit floor and multiplier; defaults disable the evaluator.
 * Output is a bounded risky-allocation fraction, not an order instruction.
 */
function cppiSizing(context: FormulaContext): number | null {
  const curve = context.equityCurve;
  const floorFraction = context.config.cppiFloorFraction;
  const multiplier = context.config.cppiMultiplier;
  const cap = context.config.kellyCap;
  if (!curve || curve.length < 2 || !Number.isFinite(context.now) ||
      !Number.isFinite(floorFraction) || floorFraction <= 0 || floorFraction >= 1 ||
      !Number.isFinite(multiplier) || multiplier <= 0 ||
      !Number.isFinite(cap) || cap <= 0) return null;

  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const point of curve) {
    if (!Number.isFinite(point.timestamp) || point.timestamp <= previousTimestamp ||
        point.timestamp > context.now || !Number.isFinite(point.equity) || point.equity <= 0) return null;
    previousTimestamp = point.timestamp;
  }

  const initialEquity = curve[0]?.equity;
  const currentEquity = curve[curve.length - 1]?.equity;
  if (initialEquity === undefined || currentEquity === undefined || !(initialEquity > 0) || !(currentEquity > 0)) return null;
  const floorValue = initialEquity * floorFraction;
  const cushion = Math.max(0, currentEquity - floorValue);
  const allocation = multiplier * cushion / currentEquity;
  if (!Number.isFinite(allocation)) return null;
  return Math.max(0, Math.min(1, cap, allocation));
}

export const BATCH31_FORMULA_IDS: readonly string[] = ['cppi_sizing'];

export function registerBatch31Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'cppi_sizing',
    name: 'Constant Proportion Portfolio Insurance (CPPI) Sizing',
    category: 'simulation_greeks_risk',
    role: 'SIZING',
    weight: 0.7,
    evaluate: cppiSizing,
  });
}
