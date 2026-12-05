import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

/**
 * Batch 44 — two distinct RET-only evaluators.
 *
 * 1) Zivot-Andrews unit-root diagnostic with one unknown structural break.
 * 2) HAR-RV volatility forecast used only as a volatility-scaled momentum
 *    heuristic (SIGNAL). Neither is a p-value, critical-value test, causal
 *    claim, calibrated risk limit or validated predictive edge.
 */

const MIN_SAMPLES = 120;
const MAX_SAMPLES = 250;

function finiteSeries(values: readonly number[]): boolean {
  return values.length > 0 && values.every((value) => Number.isFinite(value));
}

export function leastSquares(rows: readonly (readonly number[])[], responses: readonly number[]): number[] | null {
  const predictors = rows[0]?.length ?? 0;
  if (predictors <= 0 || rows.length !== responses.length || rows.length < predictors + 2) return null;
  const matrix = Array.from({ length: predictors }, () => new Array<number>(predictors + 1).fill(0));
  for (let row = 0; row < rows.length; row += 1) {
    const x = rows[row];
    const y = responses[row];
    if (!x || y === undefined) return null;
    for (let i = 0; i < predictors; i += 1) {
      const xi = x[i];
      if (xi === undefined) return null;
      matrix[i]![predictors] = (matrix[i]![predictors] ?? 0) + xi * y;
      for (let j = 0; j < predictors; j += 1) {
        matrix[i]![j] = (matrix[i]![j] ?? 0) + xi * (x[j] ?? 0);
      }
    }
  }
  const tolerance = 1e-18;
  for (let column = 0; column < predictors; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < predictors; row += 1) {
      if (Math.abs(matrix[row]?.[column] ?? 0) > Math.abs(matrix[pivot]?.[column] ?? 0)) pivot = row;
    }
    const a = matrix[pivot];
    const b = matrix[column];
    if (!a || !b) return null;
    matrix[pivot] = b;
    matrix[column] = a;
    const factor = a[column] ?? 0;
    if (!Number.isFinite(factor) || Math.abs(factor) < tolerance) return null;
    for (let index = column; index <= predictors; index += 1) {
      const value = a[index];
      if (value !== undefined) a[index] = value / factor;
    }
    for (let row = 0; row < predictors; row += 1) {
      if (row === column) continue;
      const other = matrix[row];
      if (!other) return null;
      const multiplier = other[column] ?? 0;
      for (let index = column; index <= predictors; index += 1) {
        const value = other[index];
        const base = a[index];
        if (value !== undefined && base !== undefined) other[index] = value - multiplier * base;
      }
    }
  }
  const coefficients = matrix.map((row) => row[predictors] ?? Number.NaN);
  return finiteSeries(coefficients) ? coefficients : null;
}

/** Minimum ADF-style t-statistic across one allowed structural break. */
export function zivotAndrewsStatistic(logPrices: readonly number[]): number | null {
  if (!Array.isArray(logPrices) || logPrices.length < MIN_SAMPLES + 2 || logPrices.length > MAX_SAMPLES + 2 || !finiteSeries(logPrices)) return null;
  const deltas: number[] = [];
  const levels: number[] = [];
  for (let index = 2; index < logPrices.length; index += 1) {
    const level = logPrices[index - 1];
    const delta = (logPrices[index] ?? Number.NaN) - (level ?? Number.NaN);
    const laggedDelta = (level ?? Number.NaN) - (logPrices[index - 2] ?? Number.NaN);
    if (!Number.isFinite(level) || !Number.isFinite(delta) || !Number.isFinite(laggedDelta)) return null;
    levels.push(level);
    deltas.push(delta);
  }
  const n = levels.length;
  if (n < MIN_SAMPLES) return null;
  let minimum = Number.POSITIVE_INFINITY;
  const start = Math.floor(n * 0.15);
  const end = Math.floor(n * 0.85);
  for (let breakIndex = start; breakIndex <= end; breakIndex += 1) {
    const rows: number[][] = [];
    for (let index = 0; index < n; index += 1) {
      const laggedDelta = index === 0 ? 0 : (deltas[index - 1] ?? 0);
      rows.push([1, index, index >= breakIndex ? index - breakIndex : 0, laggedDelta]);
    }
    const coefficients = leastSquares(rows, deltas);
    const levelCoefficient = coefficients?.[1];
    if (coefficients === null || levelCoefficient === undefined || !Number.isFinite(levelCoefficient)) return null;
    const residuals = deltas.map((value, index) => {
      const row = rows[index] ?? [];
      return value - (coefficients[0] ?? 0) - levelCoefficient * (row[1] ?? 0)
        - (coefficients[2] ?? 0) * (row[2] ?? 0) - (coefficients[3] ?? 0) * (row[3] ?? 0);
    });
    if (!finiteSeries(residuals)) return null;
    const mean = residuals.reduce((sum, value) => sum + value, 0) / residuals.length;
    const variance = residuals.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, residuals.length - 4);
    const sxx = rows.reduce((sum, row) => sum + ((row[1] ?? 0) - n / 2) ** 2, 0);
    if (!(variance > 1e-16) || !(sxx > 1e-12)) return null;
    const standardError = Math.sqrt(variance / sxx);
    const statistic = levelCoefficient / standardError;
    if (!Number.isFinite(statistic)) return null;
    minimum = Math.min(minimum, statistic);
  }
  return Number.isFinite(minimum) ? minimum : null;
}

export function zivotAndrewsScore(context: FormulaContext): number | null {
  const closes = context.features.closes.slice(-(MAX_SAMPLES + 1));
  if (!finiteSeries(closes) || closes.some((value) => value <= 0)) return null;
  const statistic = zivotAndrewsStatistic(closes.map((value) => Math.log(value)));
  return statistic === null ? null : Math.max(0, Math.min(1, 1 / (1 + Math.exp(statistic + 3.5))));
}

/** Heterogeneous autoregressive realized-volatility one-step forecast. */
export function harRealizedVolatility(returns: readonly number[]): number | null {
  if (!Array.isArray(returns) || returns.length < MIN_SAMPLES + 22 || returns.length > MAX_SAMPLES || !finiteSeries(returns)) return null;
  const rv = returns.map((value) => value * value);
  const dependent: number[] = [];
  const rows: number[][] = [];
  for (let index = 22; index < rv.length; index += 1) {
    const daily = rv[index - 1] ?? Number.NaN;
    const weekly = (rv.slice(index - 5, index).reduce((sum, value) => sum + value, 0)) / 5;
    const monthly = (rv.slice(index - 22, index).reduce((sum, value) => sum + value, 0)) / 22;
    if (!Number.isFinite(daily) || !Number.isFinite(weekly) || !Number.isFinite(monthly)) return null;
    rows.push([1, daily, weekly, monthly]);
    dependent.push(rv[index] ?? Number.NaN);
  }
  if (!finiteSeries(dependent)) return null;
  const coefficients = leastSquares(rows, dependent);
  if (!coefficients) return null;
  const last = rv[rv.length - 1] ?? Number.NaN;
  const week = rv.slice(-5).reduce((sum, value) => sum + value, 0) / 5;
  const month = rv.slice(-22).reduce((sum, value) => sum + value, 0) / 22;
  const forecast = (coefficients[0] ?? 0) + (coefficients[1] ?? 0) * last
    + (coefficients[2] ?? 0) * week + (coefficients[3] ?? 0) * month;
  return Number.isFinite(forecast) && forecast > 0 ? forecast : null;
}

export function harVolatilityScaledMomentum(context: FormulaContext): number | null {
  const returns = context.features.logReturns.slice(-MAX_SAMPLES);
  const forecast = harRealizedVolatility(returns);
  const last = returns[returns.length - 1];
  if (forecast === null || last === undefined || !Number.isFinite(last)) return null;
  const scaled = Math.sign(last) * Math.min(1, Math.abs(last) / Math.sqrt(forecast));
  return Number.isFinite(scaled) ? Math.max(-1, Math.min(1, scaled)) : null;
}

export const BATCH44_FORMULA_IDS: readonly string[] = [
  'zivot_andrews_stationarity_risk_filter',
  'har_realized_volatility_signal',
];

export function registerBatch44Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'zivot_andrews_stationarity_risk_filter',
    name: 'Zivot-Andrews One-Break Stationarity Diagnostic',
    category: 'mean_reversion_statarb', role: 'RISK_FILTER', weight: 0.8,
    evaluate: zivotAndrewsScore,
  });
  engine.registerFormula({
    id: 'har_realized_volatility_signal',
    name: 'HAR-RV Volatility-Scaled Momentum (research)',
    category: 'return_momentum_volatility', role: 'SIGNAL', weight: 0.7,
    evaluate: harVolatilityScaledMomentum,
  });
}
