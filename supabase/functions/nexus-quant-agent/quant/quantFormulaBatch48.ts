import type { Candle, FormulaCategory, FormulaContext, FormulaRole, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

/**
 * Batch48 — three catalogue rows still absent from the registry, each backed by
 * the existing OHLCV / multi-asset / timestamped-trade contracts.
 *
 *  1. vwap_signal (SIGNAL, OHLCV)
 *  2. johansen_trace_test_risk_filter (RISK_FILTER, aligned multi-asset)
 *  3. almgren_chriss_market_impact_sizing (SIZING, TRADES)
 *
 * Research outputs only. No order, capital allocation, p-value or edge claim.
 */
const MIN_BARS = 100;
const MAX_BARS = 250;
const MIN_ASSETS = 3;
const MAX_ASSETS = 5;
const EPSILON = 1e-10;
const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
  W1: 7 * 24 * 60 * 60_000,
};
type Matrix = number[][];

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}
function mean(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : Number.NaN;
}
function variance(values: readonly number[]): number {
  if (values.length < 2) return Number.NaN;
  const average = mean(values);
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
}
function transpose(matrix: Matrix): Matrix {
  return matrix[0] ? matrix[0].map((_, column) => matrix.map((row) => row[column]!)) : [];
}
function multiply(a: Matrix, b: Matrix): Matrix | null {
  if (!a.length || !b.length || a[0]!.length !== b.length) return null;
  const bt = transpose(b);
  return a.map((row) => bt.map((column) => row.reduce((sum, value, i) => sum + value * column[i]!, 0)));
}
function inverse(input: Matrix): Matrix | null {
  const size = input.length;
  if (size < 2 || input.some((row) => row.length !== size || !row.every(finite))) return null;
  const augmented = input.map((row, i) => [
    ...row, ...Array.from({ length: size }, (_, j) => i === j ? 1 : 0),
  ]);
  const scale = Math.max(...input.map((row, i) => Math.abs(row[i] ?? 0)));
  if (!(scale > 0) || !finite(scale)) return null;
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(augmented[row]![column]!) > Math.abs(augmented[pivot]![column]!)) pivot = row;
    }
    if (Math.abs(augmented[pivot]![column]!) <= scale * 1e-12) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot]!, augmented[column]!];
    const divisor = augmented[column]![column]!;
    for (let j = 0; j < 2 * size; j += 1) augmented[column]![j] = augmented[column]![j]! / divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = augmented[row]![column]!;
      for (let j = 0; j < 2 * size; j += 1) {
        augmented[row]![j] = augmented[row]![j]! - factor * augmented[column]![j]!;
      }
    }
  }
  const result = augmented.map((row) => row.slice(size));
  return result.every((row) => row.every(finite)) ? result : null;
}
function cholesky(matrix: Matrix): Matrix | null {
  const size = matrix.length;
  const lower = Array.from({ length: size }, () => Array<number>(size).fill(0));
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let value = matrix[i]![j]!;
      for (let k = 0; k < j; k += 1) value -= lower[i]![k]! * lower[j]![k]!;
      if (i === j) {
        if (!(value > EPSILON) || !finite(value)) return null;
        lower[i]![j] = Math.sqrt(value);
      } else {
        if (!(lower[j]![j]! > 0)) return null;
        lower[i]![j] = value / lower[j]![j]!;
      }
    }
  }
  return lower;
}
function solveLower(lower: Matrix, rhs: readonly number[]): number[] | null {
  const size = lower.length;
  if (rhs.length !== size) return null;
  const result = Array<number>(size).fill(0);
  for (let i = 0; i < size; i += 1) {
    let value = rhs[i]!;
    for (let j = 0; j < i; j += 1) value -= lower[i]![j]! * result[j]!;
    if (!(Math.abs(lower[i]![i]!) > EPSILON)) return null;
    result[i] = value / lower[i]![i]!;
  }
  return finite(result) ? result : null;
}
/** Symmetric eigenvalues by cyclic Jacobi rotations; descending order. */
function symmetricEigenvalues(input: Matrix): number[] | null {
  const size = input.length;
  if (size < 2 || input.some((row) => row.length !== size || !row.every(finite))) return null;
  const a = input.map((row) => [...row]);
  for (let iteration = 0; iteration < 100 * size * size; iteration += 1) {
    let p = 0, q = 1, largest = 0;
    for (let i = 0; i < size; i += 1) for (let j = i + 1; j < size; j += 1) {
      const magnitude = Math.abs(a[i]![j]!);
      if (magnitude > largest) { largest = magnitude; p = i; q = j; }
    }
    if (largest <= 1e-12) break;
    const app = a[p]![p]!, aqq = a[q]![q]!, apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const cosine = 1 / Math.sqrt(1 + t * t), sine = t * cosine;
    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0; a[q]![p] = 0;
    for (let k = 0; k < size; k += 1) {
      if (k === p || k === q) continue;
      const akp = a[k]![p]!, akq = a[k]![q]!;
      a[k]![p] = cosine * akp - sine * akq;
      a[p]![k] = a[k]![p]!;
      a[k]![q] = sine * akp + cosine * akq;
      a[q]![k] = a[k]![q]!;
    }
  }
  const values = a.map((row, i) => row[i]!).sort((left, right) => right - left);
  return values.every((value) => finite(value)) ? values : null;
}

/** Closed, strictly spaced, ascending candles. */
function closedCandles(candles: readonly Candle[], interval: number, now: number): Candle[] | null {
  if (!Array.isArray(candles) || candles.length < MIN_BARS) return null;
  const result: Candle[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const candle of candles) {
    if (!Number.isSafeInteger(candle.openTime) || candle.openTime <= previous
      || candle.openTime > now || !finite(candle.close) || !(candle.close > 0)
      || !finite(candle.high) || !finite(candle.low) || !finite(candle.volume)) return null;
    if (candle.openTime + interval > now) { previous = candle.openTime; continue; }
    if (previous > Number.NEGATIVE_INFINITY && candle.openTime - previous !== interval) return null;
    result.push(candle);
    previous = candle.openTime;
  }
  return result.length >= MIN_BARS ? result.slice(-MAX_BARS) : null;
}

/** VWAP of typical price over closed candles, expressed as a bounded deviation. */
function vwapSignal(ctx: FormulaContext, interval: number, now: number): number | null {
  const candles = closedCandles(ctx.candles, interval, now);
  if (!candles) return null;
  const window = candles.slice(-60);
  let weighted = 0;
  let volume = 0;
  for (const candle of window) {
    if (!(candle.volume > 0) || !(candle.high >= candle.low) || !(candle.close > 0)) return null;
    const typical = (candle.high + candle.low + candle.close) / 3;
    weighted += typical * candle.volume;
    volume += candle.volume;
  }
  if (!(volume > 0) || !finite(weighted)) return null;
  const latest = window[window.length - 1]!;
  const vwap = weighted / volume;
  if (!(vwap > 0)) return null;
  const deviation = latest.close / vwap - 1;
  return finite(deviation) ? clamp(Math.tanh(deviation * 100), -1, 1) : null;
}

/** Johansen trace statistic for the rank-zero restriction, bounded to [0,1]. */
function johansenTrace(ctx: FormulaContext, interval: number, now: number): number | null {
  const sources: Array<{ symbol: string; candles: readonly Candle[] }> = [
    { symbol: ctx.symbol, candles: ctx.candles },
  ];
  const seen = new Set<string>([ctx.symbol]);
  for (const [symbol, candles] of Object.entries(ctx.peerCandles).sort(([a], [b]) => a.localeCompare(b))) {
    if (!seen.has(symbol) && candles.length >= MIN_BARS) {
      sources.push({ symbol, candles });
      seen.add(symbol);
    }
    if (sources.length >= MAX_ASSETS) break;
  }
  if (sources.length < MIN_ASSETS) return null;
  const series: number[][] = [];
  let times: number[] | null = null;
  for (const source of sources) {
    const candles = closedCandles(source.candles, interval, now);
    if (!candles) return null;
    const openTimes = candles.map((candle) => candle.openTime);
    if (times === null) times = openTimes;
    else if (times.length !== openTimes.length || times.some((time, i) => time !== openTimes[i])) return null;
    series.push(candles.map((candle) => Math.log(candle.close)));
  }
  if (!times || times.length < MIN_BARS + 1 || times.length > MAX_BARS + 1) return null;
  const observations = times.length - 1;
  const levels: Matrix = Array.from({ length: observations }, (_, t) => series.map((row) => row[t]!));
  const differences: Matrix = Array.from({ length: observations }, (_, t) => series.map((row) => row[t + 1]! - row[t]!));
  for (const matrix of [levels, differences]) {
    const columns = matrix[0]!.length;
    for (let column = 0; column < columns; column += 1) {
      const average = mean(matrix.map((row) => row[column]!));
      for (const row of matrix) row[column] = row[column]! - average;
    }
  }
  const covariance = (left: Matrix, right: Matrix): Matrix | null => {
    const product = multiply(transpose(left), right);
    return product ? product.map((row) => row.map((value) => value / observations)) : null;
  };
  const raw00 = covariance(differences, differences);
  const raw11 = covariance(levels, levels);
  const s10 = covariance(levels, differences);
  if (!raw00 || !raw11 || !s10) return null;
  // Ridge regularization keeps near-collinear cointegrated systems identifiable;
  // the statistic remains a bounded research diagnostic, not exact MLE.
  const ridge = (raw00.reduce((sum, row, i) => sum + Math.abs(row[i] ?? 0), 0)
    + raw11.reduce((sum, row, i) => sum + Math.abs(row[i] ?? 0), 0)) / (2 * raw00.length) * 1e-6;
  if (!(ridge > 0) || !finite(ridge)) return null;
  const s00 = raw00.map((row, i) => row.map((value, j) => value + (i === j ? ridge : 0)));
  const s11 = raw11.map((row, i) => row.map((value, j) => value + (i === j ? ridge : 0)));
  const s00Inverse = inverse(s00);
  const lower = cholesky(s11);
  const lowerInverse = lower ? inverse(lower) : null;
  if (!s00Inverse || !lowerInverse) return null;
  const first = multiply(s10, s00Inverse);
  const middle = first ? multiply(first, transpose(s10)) : null;
  const leftWhitened = middle ? multiply(lowerInverse, middle) : null;
  const whitened = leftWhitened ? multiply(leftWhitened, transpose(lowerInverse)) : null;
  if (!whitened) return null;
  for (let i = 0; i < whitened.length; i += 1) for (let j = i + 1; j < whitened.length; j += 1) {
    const value = (whitened[i]![j]! + whitened[j]![i]!) / 2;
    whitened[i]![j] = value;
    whitened[j]![i] = value;
  }
  const eigenvalues = symmetricEigenvalues(whitened);
  if (!eigenvalues || eigenvalues.some((value) => !(value >= -1e-9) || !(value <= 1 + 1e-9))) return null;
  let trace = 0;
  for (const value of eigenvalues) trace += -Math.log(1 - clamp(value, 0, 1 - 1e-9));
  if (!finite(trace) || trace < 0) return null;
  return clamp(1 - Math.exp(-trace / observations), 0, 1);
}

/** Almgren–Chriss bounded sizing: temporary impact plus risk-aversion term. */
function almgrenChriss(ctx: FormulaContext, interval: number, now: number): number | null {
  const candles = closedCandles(ctx.candles, interval, now);
  if (!candles) return null;
  const returns: number[] = [];
  for (let i = candles.length - 60 + 1; i < candles.length; i += 1) {
    returns.push(Math.log(candles[i]!.close / candles[i - 1]!.close));
  }
  const sigma = variance(returns);
  if (!finite(sigma) || !(sigma > 0)) return null;
  const tuning = ctx.config as unknown as Record<string, unknown>;
  const horizonBars = finite(tuning.executionHorizonBars)
    ? clamp(tuning.executionHorizonBars as number, 1, 24) : 3;
  const riskAversion = finite(tuning.riskAversion)
    ? clamp(tuning.riskAversion as number, 0, 10) : 3;
  const advWindow = candles.slice(-60);
  let advQuote = 0;
  for (const candle of advWindow) {
    if (!(candle.volume > 0)) return null;
    advQuote += candle.volume * candle.close;
  }
  advQuote /= advWindow.length;
  if (!(advQuote > 0)) return null;
  const trades = ctx.trades;
  if (!Array.isArray(trades) || trades.length < 20) return null;
  let tradeQuote = 0;
  let previousId = Number.NEGATIVE_INFINITY;
  let latest = 0;
  for (const trade of trades) {
    if (!Number.isSafeInteger(trade.id) || trade.id <= previousId
      || !Number.isSafeInteger(trade.timestamp) || trade.timestamp > now
      || !finite(trade.price) || !(trade.price > 0)
      || !finite(trade.quantity) || !(trade.quantity > 0)) return null;
    previousId = trade.id;
    latest = Math.max(latest, trade.timestamp);
    if (trade.timestamp >= now - interval * 12) tradeQuote += trade.price * trade.quantity;
  }
  if (!(now - latest <= 2 * interval) || !(tradeQuote > 0)) return null;
  const participation = clamp(tradeQuote / (advQuote * 12), 0, 1);
  if (!(participation > 0)) return null;
  const temporary = sigma ** 0.5 * Math.sqrt(participation);
  const permanent = riskAversion * sigma * participation / horizonBars;
  const cost = temporary + permanent;
  return finite(cost) ? clamp(1 / (1 + 10 * cost), 0, 1) : null;
}

export const BATCH48_FORMULA_IDS: readonly string[] = [
  'vwap_signal',
  'johansen_trace_test_risk_filter',
  'almgren_chriss_market_impact_sizing',
];

type Evaluator = (ctx: FormulaContext) => number | null;
const DEFINITIONS: ReadonlyArray<{
  index: number;
  name: string;
  category: FormulaCategory;
  role: FormulaRole;
  weight: number;
  evaluate: Evaluator;
}> = [
  {
    index: 0, name: 'Volume-Weighted Average Price Deviation', category: 'return_momentum_volatility',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => vwapSignal(ctx, TIMEFRAME_MS[ctx.timeframe], ctx.now),
  },
  {
    index: 1, name: 'Johansen Trace Cointegration Test', category: 'mean_reversion_statarb',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => johansenTrace(ctx, TIMEFRAME_MS[ctx.timeframe], ctx.now),
  },
  {
    index: 2, name: 'Almgren–Chriss Market Impact Sizing', category: 'simulation_greeks_risk',
    role: 'SIZING', weight: 0.6,
    evaluate: (ctx) => almgrenChriss(ctx, TIMEFRAME_MS[ctx.timeframe], ctx.now),
  },
];

export function registerBatch48Formulas(engine: QuantFormulaEngine): void {
  for (const definition of DEFINITIONS) {
    engine.registerFormula({
      id: BATCH48_FORMULA_IDS[definition.index]!,
      name: definition.name,
      category: definition.category,
      role: definition.role,
      weight: definition.weight,
      evaluate: definition.evaluate,
    });
  }
}
