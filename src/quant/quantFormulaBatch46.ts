import type { Candle, FormulaContext, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

/**
 * Batch46 — Johansen VECM rank-one basket weights.
 *
 * Computes the largest generalized eigenvector of
 * (S10 S00^-1 S01) v = lambda S11 v, where S00/S11 are the covariance
 * matrices of differenced and lagged log-price levels. The first vector
 * coefficient is normalized by the vector's L1 norm and returned as the
 * current asset's absolute hedge-weight share. It is a research SIZING
 * diagnostic, not a capital allocation or proof of cointegration.
 */
const MIN_RETURNS = 100;
const MAX_RETURNS = 250;
const MAX_ASSETS = 5;
const EPSILON = 1e-10;
const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 5 * 60_000, M15: 15 * 60_000, M30: 30 * 60_000,
  H1: 60 * 60_000, H4: 4 * 60 * 60_000, D1: 24 * 60 * 60_000,
};

type Matrix = number[][];

function finite(values: readonly number[]): boolean {
  return values.length > 0 && values.every(Number.isFinite);
}

function transpose(a: Matrix): Matrix {
  return a[0] ? a[0].map((_, column) => a.map((row) => row[column]!)) : [];
}

function multiply(a: Matrix, b: Matrix): Matrix | null {
  if (!a.length || !b.length || a[0]!.length !== b.length) return null;
  const bt = transpose(b);
  return a.map((row) => bt.map((column) =>
    row.reduce((sum, value, index) => sum + value * column[index]!, 0)));
}

function inverse(input: Matrix): Matrix | null {
  const n = input.length;
  if (n < 2 || input.some((row) => row.length !== n || !finite(row))) return null;
  const a: Matrix = input.map((row, i) => [
    ...row, ...Array.from({ length: n }, (_, j) => i === j ? 1 : 0),
  ]);
  const scale = Math.max(...input.map((row, i) => Math.abs(row[i] ?? 0)));
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  for (let column = 0; column < n; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < n; row += 1) {
      if (Math.abs(a[row]![column]!) > Math.abs(a[pivot]![column]!)) pivot = row;
    }
    if (Math.abs(a[pivot]![column]!) <= scale * 1e-12) return null;
    [a[column], a[pivot]] = [a[pivot]!, a[column]!];
    const divisor = a[column]![column]!;
    for (let j = 0; j < 2 * n; j += 1) a[column]![j] = a[column]![j]! / divisor;
    for (let row = 0; row < n; row += 1) {
      if (row === column) continue;
      const factor = a[row]![column]!;
      for (let j = 0; j < 2 * n; j += 1) {
        a[row]![j] = a[row]![j]! - factor * a[column]![j]!;
      }
    }
  }
  const result = a.map((row) => row.slice(n));
  return result.every(finite) ? result : null;
}

function cholesky(a: Matrix): Matrix | null {
  const n = a.length;
  const lower: Matrix = Array.from({ length: n }, () => Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let value = a[i]![j]!;
      for (let k = 0; k < j; k += 1) value -= lower[i]![k]! * lower[j]![k]!;
      if (i === j) {
        if (!(value > 1e-12) || !Number.isFinite(value)) return null;
        lower[i]![j] = Math.sqrt(value);
      } else {
        const diagonal = lower[j]![j]!;
        if (!(diagonal > 0)) return null;
        lower[i]![j] = value / diagonal;
      }
    }
  }
  return lower;
}

function solveLower(lower: Matrix, rhs: readonly number[]): number[] | null {
  const n = lower.length;
  if (rhs.length !== n) return null;
  const result = Array<number>(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    let value = rhs[i]!;
    for (let j = 0; j < i; j += 1) value -= lower[i]![j]! * result[j]!;
    const diagonal = lower[i]![i]!;
    if (!(Math.abs(diagonal) > 1e-12)) return null;
    result[i] = value / diagonal;
  }
  return finite(result) ? result : null;
}

function solveUpperFromLower(lower: Matrix, rhs: readonly number[]): number[] | null {
  const n = lower.length;
  if (rhs.length !== n) return null;
  const result = Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    let value = rhs[i]!;
    for (let j = i + 1; j < n; j += 1) value -= lower[j]![i]! * result[j]!;
    const diagonal = lower[i]![i]!;
    if (!(Math.abs(diagonal) > 1e-12)) return null;
    result[i] = value / diagonal;
  }
  return finite(result) ? result : null;
}

/** Jacobi eigensolver for a real symmetric matrix; columns of vectors are eigenvectors. */
function largestSymmetricEigenvector(input: Matrix): number[] | null {
  const n = input.length;
  if (n < 2 || input.some((row) => row.length !== n || !finite(row))) return null;
  const a = input.map((row) => [...row]);
  const vectors: Matrix = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => i === j ? 1 : 0));
  let converged = false;
  for (let iteration = 0; iteration < 100 * n * n; iteration += 1) {
    let p = 0, q = 1, largest = 0;
    for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) {
      const magnitude = Math.abs(a[i]![j]!);
      if (magnitude > largest) { largest = magnitude; p = i; q = j; }
    }
    if (largest <= 1e-12) { converged = true; break; }
    const app = a[p]![p]!, aqq = a[q]![q]!, apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const cosine = 1 / Math.sqrt(1 + t * t), sine = t * cosine;
    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0; a[q]![p] = 0;
    for (let k = 0; k < n; k += 1) {
      if (k === p || k === q) continue;
      const akp = a[k]![p]!, akq = a[k]![q]!;
      a[k]![p] = cosine * akp - sine * akq;
      a[p]![k] = a[k]![p]!;
      a[k]![q] = sine * akp + cosine * akq;
      a[q]![k] = a[k]![q]!;
    }
    for (let k = 0; k < n; k += 1) {
      const vkp = vectors[k]![p]!, vkq = vectors[k]![q]!;
      vectors[k]![p] = cosine * vkp - sine * vkq;
      vectors[k]![q] = sine * vkp + cosine * vkq;
    }
  }
  if (!converged) return null;
  let index = 0;
  for (let i = 1; i < n; i += 1) if (a[i]![i]! > a[index]![index]!) index = i;
  const eigenvalue = a[index]![index]!;
  if (!(eigenvalue > 0) || eigenvalue > 1 + 1e-6) return null;
  const result = vectors.map((row) => row[index]!);
  return finite(result) ? result : null;
}

function alignedLogPrices(context: FormulaContext): number[][] | null {
  const interval = TIMEFRAME_MS[context.timeframe];
  if (!(interval > 0) || !Number.isFinite(context.now)) return null;
  const sources: Array<{ symbol: string; candles: readonly Candle[] }> = [];
  const seen = new Set<string>();
  const add = (symbol: string, candles: readonly Candle[]): boolean => {
    if (!symbol || symbol === context.symbol || seen.has(symbol)) return false;
    seen.add(symbol); sources.push({ symbol, candles }); return true;
  };
  const benchmarkSymbol = context.config.benchmarkSymbol;
  if (benchmarkSymbol && benchmarkSymbol !== context.symbol && context.benchmarkCandles.length > 0) {
    add(benchmarkSymbol, context.benchmarkCandles);
  }
  for (const [symbol, candles] of Object.entries(context.peerCandles).sort(([a], [b]) => a.localeCompare(b))) {
    if (symbol !== context.symbol && !seen.has(symbol)) add(symbol, candles);
  }
  if (sources.length < 2 || sources.length + 1 > MAX_ASSETS) return null;
  const all = [{ symbol: context.symbol, candles: context.candles }, ...sources];
  const series: number[][] = [];
  let commonTimes: number[] | null = null;
  for (const source of all) {
    if (!Array.isArray(source.candles)) return null;
    const times: number[] = [], logs: number[] = [];
    let previous = Number.NEGATIVE_INFINITY;
    for (const candle of source.candles) {
      if (!Number.isSafeInteger(candle.openTime) || candle.openTime <= previous
        || candle.openTime > context.now || !Number.isFinite(candle.close) || !(candle.close > 0)) return null;
      if (candle.openTime + interval > context.now) continue;
      if (times.length > 0 && candle.openTime - previous !== interval) return null;
      times.push(candle.openTime); logs.push(Math.log(candle.close)); previous = candle.openTime;
    }
    if (commonTimes === null) commonTimes = times;
    else if (times.length !== commonTimes.length || times.some((time, i) => time !== commonTimes![i])) return null;
    series.push(logs);
  }
  if (!commonTimes || commonTimes.length < MIN_RETURNS + 1 || commonTimes.length > MAX_RETURNS + 1) return null;
  return series.every((values) => values.length === commonTimes!.length && finite(values)) ? series : null;
}

/**
 * Return the absolute-L1-normalized Johansen rank-one vector, with asset zero
 * (the current symbol) first. Null means the VECM covariance system is not
 * identifiable under the strict input contract.
 */
export function estimateJohansenBasketWeights(context: FormulaContext): number[] | null {
  const levels = alignedLogPrices(context);
  if (!levels || levels.length < 3) return null;
  const assets = levels.length, observations = levels[0]!.length - 1;
  if (observations < MIN_RETURNS) return null;
  const lagged: Matrix = Array.from({ length: observations }, (_, t) =>
    levels.map((series) => series[t]!));
  const differences: Matrix = Array.from({ length: observations }, (_, t) =>
    levels.map((series) => series[t + 1]! - series[t]!));
  const levelMeans = levels.map((series) => series.slice(0, -1).reduce((sum, value) => sum + value, 0) / observations);
  const differenceMeans = levels.map((series) => {
    const diffs = series.slice(1).map((value, i) => value - series[i]!);
    return diffs.reduce((sum, value) => sum + value, 0) / observations;
  });
  for (const row of lagged) for (let j = 0; j < assets; j += 1) row[j] = row[j]! - levelMeans[j]!;
  for (const row of differences) for (let j = 0; j < assets; j += 1) row[j] = row[j]! - differenceMeans[j]!;
  const covariance = (left: Matrix, right: Matrix): Matrix => {
    const lt = transpose(left), rt = transpose(right);
    const product = multiply(lt, right);
    if (!product) return [];
    return product.map((row) => row.map((value) => value / observations));
  };
  const s00 = covariance(differences, differences);
  const s11 = covariance(lagged, lagged);
  const s10 = covariance(lagged, differences);
  const s01 = transpose(s10);
  const s00Inverse = inverse(s00);
  const lower = cholesky(s11);
  if (!s00Inverse || !lower) return null;
  const first = multiply(s10, s00Inverse);
  const middle = first ? multiply(first, s01) : null;
  const lowerInverse = inverse(lower);
  if (!middle || !lowerInverse) return null;
  const leftWhitened = multiply(lowerInverse, middle);
  const whitened = leftWhitened ? multiply(leftWhitened, transpose(lowerInverse)) : null;
  if (!whitened) return null;
  // Numerical symmetry is enforced before the Jacobi solver.
  for (let i = 0; i < assets; i += 1) for (let j = i + 1; j < assets; j += 1) {
    const value = (whitened[i]![j]! + whitened[j]![i]!) / 2;
    whitened[i]![j] = value; whitened[j]![i] = value;
  }
  const eigenvector = largestSymmetricEigenvector(whitened);
  if (!eigenvector) return null;
  const beta = solveUpperFromLower(lower, eigenvector);
  if (!beta) return null;
  const norm = beta.reduce((sum, value) => sum + Math.abs(value), 0);
  if (!(norm > EPSILON) || !Number.isFinite(norm)) return null;
  const weights = beta.map((value) => Math.abs(value) / norm);
  return finite(weights) && Math.abs(weights.reduce((sum, value) => sum + value, 0) - 1) < 1e-8
    ? weights : null;
}

function evaluate(context: FormulaContext): number | null {
  const weights = estimateJohansenBasketWeights(context);
  return weights?.[0] ?? null;
}

export const BATCH46_FORMULA_IDS: readonly string[] = ['johansen_basket_weights_sizing'];

export function registerBatch46Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: BATCH46_FORMULA_IDS[0]!,
    name: 'Johansen VECM Basket Weight (SIZING)',
    category: 'mean_reversion_statarb',
    role: 'SIZING',
    weight: 0.6,
    evaluate,
  });
}
