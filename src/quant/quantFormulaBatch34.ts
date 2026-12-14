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
const MIN_RETURNS = 256;
const EPSILON = 1e-10;

interface StandardizedPanel {
  readonly returns: readonly (readonly number[])[];
  readonly standardized: readonly (readonly number[])[];
  readonly correlation: readonly (readonly number[])[];
  readonly latestZ: readonly number[];
  readonly observations: number;
}

function strictSeries(candles: readonly Candle[], now: number, intervalMs: number): {
  timestamps: number[];
  closes: number[];
} | null {
  if (!Array.isArray(candles) || candles.length < MIN_RETURNS + 1) return null;
  const timestamps: number[] = [];
  const closes: number[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const candle of candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previous ||
        candle.openTime > now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (timestamps.length > 0 && candle.openTime - previous !== intervalMs) return null;
    timestamps.push(candle.openTime);
    closes.push(candle.close);
    previous = candle.openTime;
  }
  return { timestamps, closes };
}

function logReturns(closes: readonly number[]): number[] | null {
  const result: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const previous = closes[i - 1];
    const current = closes[i];
    if (previous === undefined || current === undefined) return null;
    const value = Math.log(current / previous);
    if (!Number.isFinite(value)) return null;
    result.push(value);
  }
  return result.length >= MIN_RETURNS ? result : null;
}

function hasVariance(values: readonly number[]): boolean {
  if (values.length < 2) return false;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Number.isFinite(variance) && variance > EPSILON;
}

function buildStandardizedPanel(context: FormulaContext): StandardizedPanel | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  if (!Number.isFinite(context.now) || !Number.isFinite(intervalMs)) return null;
  const target = strictSeries(context.candles, context.now, intervalMs);
  if (!target) return null;
  const targetReturns = logReturns(target.closes);
  if (!targetReturns || !hasVariance(targetReturns)) return null;
  const series: number[][] = [targetReturns];

  for (const candles of Object.values(context.peerCandles)) {
    const peer = strictSeries(candles, context.now, intervalMs);
    if (!peer || peer.timestamps.length !== target.timestamps.length ||
        peer.timestamps.some((timestamp, index) => timestamp !== target.timestamps[index])) continue;
    const returns = logReturns(peer.closes);
    if (returns && returns.length === targetReturns.length && hasVariance(returns)) series.push(returns);
  }
  const p = series.length;
  const n = targetReturns.length;
  if (p < 3 || n < MIN_RETURNS || n <= p) return null;

  const standardized: number[][] = [];
  const latestZ: number[] = [];
  for (const values of series) {
    const mean = values.reduce((sum, value) => sum + value, 0) / n;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n;
    const standardDeviation = Math.sqrt(variance);
    if (!Number.isFinite(standardDeviation) || standardDeviation <= EPSILON) return null;
    const z = values.map((value) => (value - mean) / standardDeviation);
    const last = z[z.length - 1];
    if (last === undefined || !Number.isFinite(last)) return null;
    standardized.push(z);
    latestZ.push(last);
  }

  const correlation = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  for (let i = 0; i < p; i += 1) {
    for (let j = i; j < p; j += 1) {
      const left = standardized[i];
      const right = standardized[j];
      if (!left || !right) return null;
      let sum = 0;
      for (let t = 0; t < n; t += 1) {
        const x = left[t];
        const y = right[t];
        if (x === undefined || y === undefined) return null;
        sum += x * y;
      }
      const value = sum / n;
      correlation[i]![j] = value;
      correlation[j]![i] = value;
    }
  }
  return { returns: series, standardized, correlation, latestZ, observations: n };
}

/** Jacobi eigen decomposition for a small real symmetric matrix. */
function symmetricEigen(matrix: readonly (readonly number[])[]): {
  values: number[];
  vectors: number[][];
} | null {
  const n = matrix.length;
  if (n < 2 || matrix.some((row) => row.length !== n)) return null;
  const a = matrix.map((row) => [...row]);
  const vectors: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  const maxIterations = n * n * 100;

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    let p = 0;
    let q = 1;
    let largest = 0;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const value = Math.abs(a[i]?.[j] ?? 0);
        if (value > largest) {
          largest = value;
          p = i;
          q = j;
        }
      }
    }
    if (largest <= 1e-12) break;
    const app = a[p]?.[p] ?? 0;
    const aqq = a[q]?.[q] ?? 0;
    const apq = a[p]?.[q] ?? 0;
    if (Math.abs(apq) <= 1e-15) continue;
    const tau = (aqq - app) / (2 * apq);
    const sign = tau >= 0 ? 1 : -1;
    const t = sign / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const cosine = 1 / Math.sqrt(1 + t * t);
    const sine = t * cosine;

    for (let k = 0; k < n; k += 1) {
      if (k === p || k === q) continue;
      const akp = a[k]?.[p] ?? 0;
      const akq = a[k]?.[q] ?? 0;
      const nextP = cosine * akp - sine * akq;
      const nextQ = sine * akp + cosine * akq;
      a[k]![p] = nextP;
      a[p]![k] = nextP;
      a[k]![q] = nextQ;
      a[q]![k] = nextQ;
    }
    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0;
    a[q]![p] = 0;

    for (let k = 0; k < n; k += 1) {
      const vkp = vectors[k]?.[p] ?? 0;
      const vkq = vectors[k]?.[q] ?? 0;
      vectors[k]![p] = cosine * vkp - sine * vkq;
      vectors[k]![q] = sine * vkp + cosine * vkq;
    }
  }

  const order = Array.from({ length: n }, (_, index) => index)
    .sort((left, right) => (a[right]?.[right] ?? 0) - (a[left]?.[left] ?? 0));
  const values = order.map((index) => Math.max(0, a[index]?.[index] ?? 0));
  const sortedVectors = Array.from({ length: n }, (_, row) =>
    order.map((index) => vectors[row]?.[index] ?? 0));
  if (values.some((value) => !Number.isFinite(value)) ||
      sortedVectors.some((row) => row.some((value) => !Number.isFinite(value)))) return null;
  return { values, vectors: sortedVectors };
}

function pcaFactorSignal(context: FormulaContext): number | null {
  const panel = buildStandardizedPanel(context);
  if (!panel) return null;
  const eigen = symmetricEigen(panel.correlation);
  const leadingValue = eigen?.values[0];
  if (!eigen || leadingValue === undefined || leadingValue <= EPSILON) return null;
  const loadings = eigen.vectors.map((row) => row[0] ?? 0);
  if (loadings.length !== panel.latestZ.length) return null;
  const orientation = (loadings[0] ?? 0) < 0 ? -1 : 1;
  let score = 0;
  for (let i = 0; i < loadings.length; i += 1) {
    score += orientation * (loadings[i] ?? 0) * (panel.latestZ[i] ?? 0);
  }
  const standardizedFactorShock = score / Math.sqrt(leadingValue);
  return Number.isFinite(standardizedFactorShock)
    ? Math.max(-1, Math.min(1, Math.tanh(standardizedFactorShock / 2)))
    : null;
}

function marchenkoPasturSignalFraction(context: FormulaContext): number | null {
  const panel = buildStandardizedPanel(context);
  if (!panel) return null;
  const eigen = symmetricEigen(panel.correlation);
  if (!eigen) return null;
  const p = panel.correlation.length;
  const q = p / panel.observations;
  const upperNoiseEdge = (1 + Math.sqrt(q)) ** 2;
  const totalVariance = eigen.values.reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(totalVariance) || totalVariance <= EPSILON) return null;
  const signalVariance = eigen.values
    .filter((value) => value > upperNoiseEdge)
    .reduce((sum, value) => sum + value, 0);
  return Math.max(0, Math.min(1, signalVariance / totalVariance));
}

export const BATCH34_FORMULA_IDS: readonly string[] = [
  'pca_market_factor_signal',
  'marchenko_pastur_denoising_risk_filter',
];

export function registerBatch34Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'pca_market_factor_signal',
    name: 'Principal Component Market-Factor Shock',
    category: 'simulation_greeks_risk',
    role: 'SIGNAL',
    weight: 0.55,
    evaluate: pcaFactorSignal,
  });
  engine.registerFormula({
    id: 'marchenko_pastur_denoising_risk_filter',
    name: 'Marchenko-Pastur Signal-Variance Fraction',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.55,
    evaluate: marchenkoPasturSignalFraction,
  });
}
