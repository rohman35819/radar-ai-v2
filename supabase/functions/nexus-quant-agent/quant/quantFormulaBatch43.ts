import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

/**
 * Batch 43 — Phillips-Perron stationarity diagnostic (RET).
 *
 * Distinct from the existing one-lag ADF evaluator: the ADF t-statistic is
 * corrected with a Newey-West (Bartlett) heteroskedasticity/autocorrelation
 * robust variance. It is a bounded research score, NOT a MacKinnon p-value,
 * critical-value test, causal claim or trading edge. Flat/short/malformed
 * input fails closed.
 */
const MIN_OBSERVATIONS = 100;
const MAX_OBSERVATIONS = 250;

function finite(series: readonly number[]): boolean {
  return series.length > 0 && series.every((value) => Number.isFinite(value));
}

function solve(matrix: number[][], right: number[]): number[] | null {
  const n = right.length;
  const rows = matrix.map((row, index) => [...row, right[index] ?? Number.NaN]);
  for (let column = 0; column < n; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < n; row += 1) {
      const candidate = rows[row]?.[column] ?? 0;
      const current = rows[pivot]?.[column] ?? 0;
      if (Math.abs(candidate) > Math.abs(current)) pivot = row;
    }
    const pivotRow = rows[pivot];
    const currentRow = rows[column];
    if (!pivotRow || !currentRow) return null;
    rows[pivot] = currentRow;
    rows[column] = pivotRow;
    const factor = pivotRow[column] ?? Number.NaN;
    if (!Number.isFinite(factor) || Math.abs(factor) < 1e-12) return null;
    for (let index = column; index <= n; index += 1) {
      const value = pivotRow[index];
      if (value !== undefined) pivotRow[index] = value / factor;
    }
    for (let row = 0; row < n; row += 1) {
      if (row === column) continue;
      const other = rows[row];
      if (!other) return null;
      const multiplier = other[column] ?? 0;
      if (!Number.isFinite(multiplier)) return null;
      for (let index = column; index <= n; index += 1) {
        const value = other?.[index];
        const base = pivotRow[index];
        if (value !== undefined && base !== undefined) other[index] = value - multiplier * base;
      }
    }
  }
  return rows.map((row) => row[n] ?? Number.NaN);
}

function inverse(matrix: readonly (readonly number[])[]): number[][] | null {
  const n = matrix.length;
  const augmented = matrix.map((row, index) => [...row, ...Array.from({ length: n }, (_, column) => index === column ? 1 : 0)]);
  for (let column = 0; column < n; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < n; row += 1) {
      if (Math.abs(augmented[row]?.[column] ?? 0) > Math.abs(augmented[pivot]?.[column] ?? 0)) pivot = row;
    }
    const a = augmented[pivot];
    const b = augmented[column];
    if (!a || !b) return null;
    augmented[pivot] = b;
    augmented[column] = a;
    const factor = a[column] ?? Number.NaN;
    if (!Number.isFinite(factor) || Math.abs(factor) < 1e-12) return null;
    for (let index = 0; index < n * 2; index += 1) {
      const value = a[index];
      if (value !== undefined) a[index] = value / factor;
    }
    for (let row = 0; row < n; row += 1) {
      if (row === column) continue;
      const other = augmented[row];
      if (!other) return null;
      const multiplier = other[column] ?? 0;
      for (let index = 0; index < n * 2; index += 1) {
        const value = other?.[index];
        const base = a[index];
        if (value !== undefined && base !== undefined) other[index] = value - multiplier * base;
      }
    }
  }
  return augmented.map((row) => row.slice(n));
}

/** Exposed for deterministic known-value and fail-closed tests. */
export function phillipsPerronTStatistic(logPrices: readonly number[]): number | null {
  if (!Array.isArray(logPrices) || logPrices.length < MIN_OBSERVATIONS + 2 || logPrices.length > MAX_OBSERVATIONS + 2 || !finite(logPrices)) return null;
  const rows: number[][] = [];
  for (let index = 2; index < logPrices.length; index += 1) {
    const level = logPrices[index - 1];
    const delta = (logPrices[index] ?? Number.NaN) - (level ?? Number.NaN);
    const laggedDelta = (level ?? Number.NaN) - (logPrices[index - 2] ?? Number.NaN);
    if (!Number.isFinite(level) || !Number.isFinite(delta) || !Number.isFinite(laggedDelta)) return null;
    rows.push([1, level, laggedDelta, delta]);
  }
  if (rows.length < MIN_OBSERVATIONS) return null;
  const xtx = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const xty = [0, 0, 0];
  for (const row of rows) {
    const predictors = [row[0] ?? 0, row[1] ?? 0, row[2] ?? 0];
    const response = row[3] ?? Number.NaN;
    if (!Number.isFinite(response)) return null;
    for (let i = 0; i < 3; i += 1) {
      const xi = predictors[i] ?? 0;
      xty[i] = (xty[i] ?? 0) + xi * response;
      for (let j = 0; j < 3; j += 1) {
        const block = xtx[i];
        if (block) block[j] = (block[j] ?? 0) + xi * (predictors[j] ?? 0);
      }
    }
  }
  const beta = solve(xtx.map((row) => [...row]), xty);
  const inv = inverse(xtx);
  if (!beta || !inv) return null;
  const levelCoefficient = beta[1] ?? Number.NaN;
  if (!Number.isFinite(levelCoefficient) || Math.abs(levelCoefficient) < 1e-12) return null;
  const residuals = rows.map((row) => (row[3] ?? 0) - (beta[0] ?? 0) - (beta[1] ?? 0) * (row[1] ?? 0) - (beta[2] ?? 0) * (row[2] ?? 0));
  if (!finite(residuals)) return null;
  const sample = rows.length;
  const lags = Math.max(1, Math.min(12, Math.floor(4 * (sample / 100) ** (2 / 9))));
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let index = 0; index < sample; index += 1) {
    const row = rows[index];
    const e = residuals[index] ?? 0;
    if (!row) return null;
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        const block = S[i];
        if (block) block[j] = (block[j] ?? 0) + e * e * (row[i] ?? 0) * (row[j] ?? 0);
      }
    }
  }
  for (let lag = 1; lag <= lags; lag += 1) {
    const weight = 1 - lag / (lags + 1);
    for (let index = lag; index < sample; index += 1) {
      const current = rows[index];
      const previous = rows[index - lag];
      const ec = residuals[index] ?? 0;
      const ep = residuals[index - lag] ?? 0;
      if (!current || !previous) return null;
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          const block = S[i];
          const cross = ec * ep * ((current[i] ?? 0) * (previous[j] ?? 0) + (previous[i] ?? 0) * (current[j] ?? 0));
          if (block) block[j] = (block[j] ?? 0) + weight * cross;
        }
      }
    }
  }
  const invRow = inv[1];
  if (!invRow) return null;
  let variance = 0;
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      variance += (invRow[i] ?? 0) * (S[i]?.[j] ?? 0) * (invRow[j] ?? 0);
    }
  }
  if (!Number.isFinite(variance) || variance <= 1e-16) return null;
  const statistic = levelCoefficient / Math.sqrt(variance);
  return Number.isFinite(statistic) ? statistic : null;
}

export function phillipsPerronScore(context: FormulaContext): number | null {
  if (!Array.isArray(context.features.closes)) return null;
  const closes = context.features.closes.slice(-(MAX_OBSERVATIONS + 1));
  if (!finite(closes) || closes.some((value) => value <= 0)) return null;
  const logPrices = closes.map((value) => Math.log(value));
  const statistic = phillipsPerronTStatistic(logPrices);
  if (statistic === null) return null;
  return Math.max(0, Math.min(1, 1 / (1 + Math.exp(statistic + 2.86))));
}

export const BATCH43_FORMULA_IDS: readonly string[] = ['phillips_perron_stationarity_risk_filter'];

export function registerBatch43Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'phillips_perron_stationarity_risk_filter',
    name: 'Phillips-Perron Stationarity Diagnostic (Newey-West)',
    category: 'mean_reversion_statarb',
    role: 'RISK_FILTER',
    weight: 0.8,
    evaluate: phillipsPerronScore,
  });
}
