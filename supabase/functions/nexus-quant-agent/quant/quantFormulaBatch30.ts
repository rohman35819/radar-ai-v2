import type { FormulaContext, QuantFormulaEngine, TradePrint } from './quantEngine.ts';

function recentTrades(context: FormulaContext): readonly TradePrint[] | null {
  const trades = context.trades;
  if (!Number.isFinite(context.now) || !trades || trades.length < 121) return null;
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

function tradeReturns(context: FormulaContext): number[] | null {
  const trades = recentTrades(context);
  if (!trades) return null;
  const returns: number[] = [];
  for (let index = 1; index < trades.length; index += 1) {
    const previous = trades[index - 1];
    const current = trades[index];
    if (!previous || !current) return null;
    const value = Math.log(current.price / previous.price);
    if (!Number.isFinite(value)) return null;
    returns.push(value);
  }
  return returns.length >= 120 ? returns : null;
}

function realizedVariance(returns: readonly number[]): number {
  return returns.reduce((sum, value) => sum + value * value, 0);
}

function twoScaleRealizedVariance(context: FormulaContext): number | null {
  const returns = tradeReturns(context);
  if (!returns || returns.length < 120) return null;
  const n = returns.length;
  const k = Math.max(2, Math.min(20, Math.floor(Math.sqrt(n))));
  const prices = context.trades?.slice(-returns.length - 1).map((trade) => trade.price);
  if (!prices || prices.length !== n + 1) return null;

  let coarseSum = 0;
  for (let offset = 0; offset < k; offset += 1) {
    let coarseRv = 0;
    for (let index = offset + k; index < prices.length; index += k) {
      const previous = prices[index - k];
      const current = prices[index];
      if (previous === undefined || current === undefined || previous <= 0 || current <= 0) return null;
      const value = Math.log(current / previous);
      coarseRv += value * value;
    }
    coarseSum += coarseRv;
  }
  const averageCoarseRv = coarseSum / k;
  const fineRv = realizedVariance(returns);
  const estimate = (n / (n - k + 1)) * (averageCoarseRv - fineRv / k);
  if (!Number.isFinite(estimate) || !(estimate > 0)) return null;
  return 1 / (1 + Math.sqrt(estimate) * 100);
}

/** Bartlett realized kernel, using a bounded sqrt(n) bandwidth. */
function realizedKernel(context: FormulaContext): number | null {
  const returns = tradeReturns(context);
  if (!returns || returns.length < 120) return null;
  const n = returns.length;
  const bandwidth = Math.max(1, Math.min(20, Math.floor(Math.sqrt(n))));
  let kernel = realizedVariance(returns);
  for (let lag = 1; lag <= bandwidth; lag += 1) {
    let autocovariance = 0;
    for (let index = lag; index < n; index += 1) {
      const current = returns[index];
      const previous = returns[index - lag];
      if (current === undefined || previous === undefined) return null;
      autocovariance += current * previous;
    }
    const weight = 1 - lag / (bandwidth + 1);
    kernel += 2 * weight * autocovariance;
  }
  if (!Number.isFinite(kernel) || !(kernel > 0)) return null;
  return 1 / (1 + Math.sqrt(kernel) * 100);
}

/** Barndorff-Nielsen/Shephard jump test, mapped to a bounded no-jump safety score. */
function bnsJumpRiskFilter(context: FormulaContext): number | null {
  const returns = tradeReturns(context);
  if (!returns || returns.length < 120) return null;
  const n = returns.length;
  const rv = realizedVariance(returns);
  if (!(rv > 1e-16) || !Number.isFinite(rv)) return null;

  let bipower = 0;
  let quarticitySum = 0;
  for (let index = 1; index < n; index += 1) {
    const previous = returns[index - 1];
    const current = returns[index];
    if (previous === undefined || current === undefined) return null;
    bipower += Math.abs(previous) * Math.abs(current);
  }
  for (let index = 2; index < n; index += 1) {
    const lagTwo = returns[index - 2];
    const lagOne = returns[index - 1];
    const current = returns[index];
    if (lagTwo === undefined || lagOne === undefined || current === undefined) return null;
    quarticitySum += Math.pow(Math.abs(lagTwo), 4 / 3) *
      Math.pow(Math.abs(lagOne), 4 / 3) * Math.pow(Math.abs(current), 4 / 3);
  }
  bipower *= Math.PI / 2;
  if (!(bipower > 1e-16) || !Number.isFinite(bipower)) return null;
  const muFourThirds = 0.830860925029;
  const triPower = n * Math.pow(muFourThirds, -3) * quarticitySum;
  const varianceConstant = (Math.PI / 2) ** 2 + Math.PI - 5;
  const variance = (varianceConstant * Math.max(1, triPower / (bipower * bipower))) / n;
  if (!(variance > 0) || !Number.isFinite(variance)) return null;
  const z = ((rv - bipower) / rv) / Math.sqrt(variance);
  if (!Number.isFinite(z)) return null;
  return 1 / (1 + Math.max(0, z) / 3);
}

const BATCH30_FORMULAS = [
  { id: 'two_scale_realized_variance_risk_filter', name: 'Two-Scale Realized Variance (TSRV)', evaluate: twoScaleRealizedVariance },
  { id: 'realized_kernel_risk_filter', name: 'Bartlett Realized Kernel Risk Filter', evaluate: realizedKernel },
  { id: 'bns_jump_test_risk_filter', name: 'BNS Jump Test Risk Filter', evaluate: bnsJumpRiskFilter },
] as const;

export const BATCH30_FORMULA_IDS: readonly string[] = BATCH30_FORMULAS.map((formula) => formula.id);

export function registerBatch30Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH30_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: 'RISK_FILTER',
      weight: 0.9,
      evaluate: formula.evaluate,
    });
  }
}
