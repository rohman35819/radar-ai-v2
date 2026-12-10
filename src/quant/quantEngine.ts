/**
 * quantEngine.ts — NEXUS AI (radar-ai-v2) Quant Trading core.
 *
 * Strict TypeScript, zero dependencies, deterministic, NO network and NO order
 * path. Every formula is a plugin registered through `registerFormula(...)`.
 * Raw outputs are normalised with a rolling Z-Score and squashed into [-1, +1],
 * then combined into a single weighted `compositeAlphaScore`.
 *
 * PAPER / RESEARCH ONLY. `live_trading` and `withdrawal` remain false by design.
 * Heuristic Monte-Carlo/Kelly values are NOT out-of-sample validated edge and
 * must never be used to size real capital.
 */

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

export type FormulaCategory =
  | 'return_momentum_volatility'
  | 'mean_reversion_statarb'
  | 'simulation_greeks_risk';

export type TimeframeId = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1';

export interface TimeframeMeta {
  readonly binanceInterval: string;
  readonly periodsPerYear: number;
  readonly label: string;
}

export const TIMEFRAMES: readonly TimeframeId[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'];

export const TIMEFRAME_META: Readonly<Record<TimeframeId, TimeframeMeta>> = {
  M5: { binanceInterval: '5m', periodsPerYear: 365 * 24 * 12, label: '5 Menit' },
  M15: { binanceInterval: '15m', periodsPerYear: 365 * 24 * 4, label: '15 Menit' },
  M30: { binanceInterval: '30m', periodsPerYear: 365 * 24 * 2, label: '30 Menit' },
  H1: { binanceInterval: '1h', periodsPerYear: 365 * 24, label: '1 Jam' },
  H4: { binanceInterval: '4h', periodsPerYear: 365 * 6, label: '4 Jam' },
  D1: { binanceInterval: '1d', periodsPerYear: 365, label: 'Harian' },
  W1: { binanceInterval: '1w', periodsPerYear: 52, label: 'Mingguan' },
};

export const CATEGORY_LABELS: Readonly<Record<FormulaCategory, string>> = {
  return_momentum_volatility: 'Return · Momentum · Volatilitas',
  mean_reversion_statarb: 'Mean Reversion · StatArb',
  simulation_greeks_risk: 'Simulasi · Greeks · Risk',
};

export interface Candle {
  readonly openTime: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface BookTicker {
  readonly symbol: string;
  readonly bidPrice: number;
  readonly bidQty: number;
  readonly askPrice: number;
  readonly askQty: number;
}

export interface OrderBookLevel {
  readonly price: number;
  readonly qty: number;
}

export interface OrderBook {
  readonly bids: readonly OrderBookLevel[];
  readonly asks: readonly OrderBookLevel[];
}

export interface EngineConfig {
  /** Benchmark untuk strategi cross-pair / statarb. */
  readonly benchmarkSymbol: string;
  readonly riskFreeRate: number;
  /** Jumlah observasi rolling untuk normalisasi Z-Score tiap formula. */
  readonly zWindow: number;
  /** Minimum sampel sebelum sebuah formula dianggap valid. */
  readonly minSamples: number;
  readonly monteCarloPaths: number;
  readonly monteCarloSteps: number;
  /** Horizont simulasi dalam satuan bar. */
  readonly monteCarloHorizonBars: number;
  readonly takeProfitPct: number;
  readonly stopLossPct: number;
  readonly atrMultiplier: number;
  readonly maxSpreadBps: number;
  readonly minBookLiquidityUsd: number;
  /** Batas atas fractional Kelly (dari modal, bukan notional). */
  readonly kellyCap: number;
  /** Threshold absolut composite score untuk sinyal LONG/SHORT. */
  readonly signalThreshold: number;
  readonly seed: number;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  benchmarkSymbol: 'BTCUSDT',
  riskFreeRate: 0.03,
  zWindow: 120,
  minSamples: 20,
  monteCarloPaths: 512,
  monteCarloSteps: 24,
  monteCarloHorizonBars: 24,
  takeProfitPct: 0.03,
  stopLossPct: 0.015,
  atrMultiplier: 1.8,
  maxSpreadBps: 10,
  minBookLiquidityUsd: 250_000,
  kellyCap: 0.25,
  signalThreshold: 0.65,
  seed: 0x4e455855,
};

/** Input data pasar yang dikirim caller (feeder) ke engine. */
export interface FormulaInput {
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly candles: readonly Candle[];
  readonly benchmarkCandles: readonly Candle[];
  readonly ticker: BookTicker | null;
  readonly orderBook: OrderBook | null;
  /** Pasangan lain pada timeframe yang sama, untuk kovariansi/PCA. */
  readonly peerCandles: Readonly<Record<string, readonly Candle[]>>;
  readonly now: number;
}

export interface MicrostructureDiagnostics {
  readonly midPrice: number;
  readonly spreadAbs: number;
  readonly spreadBps: number;
  readonly spreadPass: boolean;
  readonly bidDepthUsd: number;
  readonly askDepthUsd: number;
  readonly totalDepthUsd: number;
  readonly liquidityPass: boolean;
  readonly imbalance: number;
}

export interface QuantFeatures {
  readonly closes: readonly number[];
  readonly logReturns: readonly number[];
  readonly lastPrice: number;
  readonly sampleStdDev: number;
  /** sigma per-bar (Realised Volatility). */
  readonly realisedVolatility: number;
  /** sigma_RV = sigma * sqrt(periodsPerYear). */
  readonly annualisedVolatility: number;
  readonly periodsPerYear: number;
  readonly logReturn: number;
  readonly returnZScore: number;
  readonly rollingMomentum: number;
  readonly sharpe: number;
  readonly sma: number;
  readonly meanReversionZ: number;
  readonly atr: number;
  readonly benchmarkReturns: readonly number[];
  readonly assetAlignedReturns: readonly number[];
  readonly correlation: number;
  readonly hedgeBeta: number;
  readonly spread: readonly number[];
  readonly spreadZScore: number;
  readonly ouKappa: number;
  readonly ouHalfLife: number;
  readonly spreadKappa: number;
  readonly spreadHalfLife: number;
  readonly adfTStat: number;
  readonly covarianceMatrix: readonly (readonly number[])[];
  readonly seriesLabels: readonly string[];
  readonly microstructure: MicrostructureDiagnostics;
}

export interface BlackScholesGreeks {
  readonly price: number;
  readonly delta: number;
  readonly gamma: number;
  readonly vega: number;
  readonly theta: number;
  readonly rho: number;
}

export interface GbmResult {
  readonly probTouchTP: number;
  readonly probTouchSL: number;
  readonly expectedReturn: number;
  readonly paths: number;
}

export interface PcaResult {
  readonly firstEigenvector: readonly number[];
  readonly explainedVariance: number;
  readonly assetLoading: number;
}

export interface AdvancedMetrics {
  readonly gbm: GbmResult;
  readonly greeks: BlackScholesGreeks;
  readonly pca: PcaResult;
  readonly kellyFraction: number;
}

export interface FormulaDefinition {
  readonly id: string;
  readonly name: string;
  readonly category: FormulaCategory;
  readonly weight: number;
  /** Harus murni: tidak boleh fetch / menulis state / melempar error. */
  readonly evaluate: (context: FormulaContext) => number | null;
}

export interface FormulaContext extends FormulaInput {
  readonly config: EngineConfig;
  readonly features: QuantFeatures;
  readonly advanced: AdvancedMetrics;
}

export interface FormulaResult {
  readonly id: string;
  readonly name: string;
  readonly category: FormulaCategory;
  readonly weight: number;
  readonly raw: number | null;
  /** Selalu dalam [-1, +1]. */
  readonly normalized: number;
  readonly samples: number;
}

export interface QuantDiagnostics {
  readonly realisedVolatility: number;
  readonly annualisedVolatility: number;
  readonly logReturn: number;
  readonly returnZScore: number;
  readonly sharpe: number;
  readonly momentum: number;
  readonly meanReversionZ: number;
  readonly ouKappa: number;
  readonly ouHalfLife: number;
  readonly correlation: number;
  readonly hedgeBeta: number;
  readonly spreadZScore: number;
  readonly spreadHalfLife: number;
  readonly adfTStat: number;
  readonly probTouchTP: number;
  readonly probTouchSL: number;
  readonly kellyFraction: number;
  readonly atr: number;
  readonly greeks: BlackScholesGreeks;
  readonly pca: PcaResult;
  readonly microstructure: MicrostructureDiagnostics;
}

export interface QuantSnapshot {
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly compositeAlphaScore: number;
  readonly categoryScores: Readonly<Record<FormulaCategory, number>>;
  readonly formulas: readonly FormulaResult[];
  readonly diagnostics: QuantDiagnostics;
  readonly direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  readonly evaluatedAt: number;
  readonly paperOnly: true;
  readonly liveTrading: false;
}

// ---------------------------------------------------------------------------
// Pure math helpers (exported untuk dipakai ulang / diuji)
// ---------------------------------------------------------------------------

export function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

export function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

export function sampleStdDevOf(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const avg = meanOf(values);
  let sumSq = 0;
  for (const value of values) {
    const diff = value - avg;
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq / (values.length - 1));
}

export function lastOf(values: readonly number[]): number | undefined {
  return values[values.length - 1];
}

export function logReturnsOf(closes: readonly number[]): number[] {
  const result: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const previous = closes[i - 1];
    const current = closes[i];
    if (previous !== undefined && current !== undefined && previous > 0 && current > 0) {
      result.push(Math.log(current / previous));
    }
  }
  return result;
}

export function zScoreLast(values: readonly number[]): number {
  const current = lastOf(values);
  if (current === undefined) return 0;
  const std = sampleStdDevOf(values);
  return std > 0 ? (current - meanOf(values)) / std : 0;
}

interface LinearRegression {
  readonly slope: number;
  readonly intercept: number;
  readonly correlation: number;
}

export function linearRegressionOf(
  x: readonly number[],
  y: readonly number[],
): LinearRegression | null {
  const size = Math.min(x.length, y.length);
  if (size < 3) return null;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < size; i += 1) {
    const xv = x[i];
    const yv = y[i];
    if (xv === undefined || yv === undefined) continue;
    sx += xv;
    sy += yv;
    sxx += xv * xv;
    syy += yv * yv;
    sxy += xv * yv;
  }
  const slopeDenominator = size * sxx - sx * sx;
  if (!Number.isFinite(slopeDenominator) || Math.abs(slopeDenominator) < 1e-12) return null;
  const slope = (size * sxy - sx * sy) / slopeDenominator;
  const intercept = (sy - slope * sx) / size;
  const corrDenominator = Math.sqrt(
    Math.max(0, (size * sxx - sx * sx) * (size * syy - sy * sy)),
  );
  const correlation = corrDenominator > 0
    ? clamp((size * sxy - sx * sy) / corrDenominator, -1, 1)
    : 0;
  return { slope, intercept, correlation };
}

function residualize(y: readonly number[], x: readonly number[]): number[] {
  const regression = linearRegressionOf(x, y);
  if (!regression) return [...y];
  return y.map((value, index) => {
    const xv = x[index];
    return xv === undefined ? value : value - (regression.intercept + regression.slope * xv);
  });
}

/**
 * Simplified ADF: Frisch–Waugh–Lovell t-statistik untuk koefisien S_{t-1}
 * pada regresi delta_S_t = a + b*S_{t-1} + c*delta_S_{t-1} + e.
 * Bukan uji ADF penuh: tidak ada p-value / critical value.
 */
export function simplifiedAdfTStat(series: readonly number[]): number {
  if (series.length < 8) return 0;
  const levels: number[] = [];
  const deltas: number[] = [];
  const laggedDeltas: number[] = [];
  for (let i = 1; i < series.length; i += 1) {
    const current = series[i];
    const previous = series[i - 1];
    if (current === undefined || previous === undefined) continue;
    levels.push(previous);
    deltas.push(current - previous);
    laggedDeltas.push(i >= 2 ? previous - (series[i - 2] ?? previous) : 0);
  }
  if (deltas.length < 8) return 0;
  const expectedLevels = residualize(levels, laggedDeltas);
  const expectedDeltas = residualize(deltas, laggedDeltas);
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < expectedLevels.length; i += 1) {
    const e = expectedLevels[i];
    const d = expectedDeltas[i];
    if (e === undefined || d === undefined) continue;
    numerator += e * d;
    denominator += e * e;
  }
  if (denominator <= 1e-12) return 0;
  const beta = numerator / denominator;
  let residualSumSq = 0;
  for (let i = 0; i < expectedLevels.length; i += 1) {
    const e = expectedLevels[i];
    const d = expectedDeltas[i];
    if (e === undefined || d === undefined) continue;
    const residual = d - beta * e;
    residualSumSq += residual * residual;
  }
  const degreesOfFreedom = Math.max(1, expectedLevels.length - 3);
  const variance = residualSumSq / degreesOfFreedom;
  const standardError = Math.sqrt(variance / denominator);
  return standardError > 0 ? clamp(beta / standardError, -20, 20) : 0;
}

export function covarianceMatrixOf(
  series: readonly (readonly number[])[],
): number[][] {
  const count = series.length;
  const matrix: number[][] = Array.from({ length: count }, () => new Array<number>(count).fill(0));
  if (count === 0) return matrix;
  const size = Math.min(...series.map((item) => item.length));
  if (size < 2) return matrix;
  const averages = series.map((item) => meanOf(item.slice(0, size)));
  for (let a = 0; a < count; a += 1) {
    const left = series[a];
    const leftMean = averages[a] ?? 0;
    if (!left) continue;
    for (let b = a; b < count; b += 1) {
      const right = series[b];
      const rightMean = averages[b] ?? 0;
      if (!right) continue;
      let sum = 0;
      for (let i = 0; i < size; i += 1) {
        const lv = left[i];
        const rv = right[i];
        if (lv === undefined || rv === undefined) continue;
        sum += (lv - leftMean) * (rv - rightMean);
      }
      const covariance = sum / (size - 1);
      const cellA = matrix[a];
      const cellB = matrix[b];
      if (cellA) cellA[b] = covariance;
      if (cellB) cellB[a] = covariance;
    }
  }
  return matrix;
}

/** Power-iteration PCA factor utama dari matrix kovarians. */
export function principalComponentOf(
  matrix: readonly (readonly number[])[],
  seed: number,
): PcaResult {
  const size = matrix.length;
  if (size === 0) return { firstEigenvector: [], explainedVariance: 0, assetLoading: 0 };
  const random = mulberry32(seed);
  let vector = Array.from({ length: size }, () => random() * 2 - 1);
  let trace = 0;
  for (let i = 0; i < size; i += 1) trace += Math.abs(matrix[i]?.[i] ?? 0);
  let eigenvalue = 0;
  for (let iteration = 0; iteration < 48; iteration += 1) {
    const next = new Array<number>(size).fill(0);
    for (let row = 0; row < size; row += 1) {
      const values = matrix[row];
      if (!values) continue;
      let sum = 0;
      for (let col = 0; col < size; col += 1) sum += (values[col] ?? 0) * (vector[col] ?? 0);
      next[row] = sum;
    }
    eigenvalue = Math.sqrt(next.reduce((total, value) => total + value * value, 0));
    if (!(eigenvalue > 1e-12)) break;
    vector = next.map((value) => value / eigenvalue);
  }
  const firstIndex = vector.findIndex((value) => Math.abs(value) > 1e-9);
  if (firstIndex >= 0 && (vector[firstIndex] ?? 0) < 0) {
    vector = vector.map((value) => -value);
  }
  const explainedVariance = trace > 0 ? clamp(Math.abs(eigenvalue) / trace, 0, 1) : 0;
  return {
    firstEigenvector: vector.map((value) => finiteOr(value, 0)),
    explainedVariance,
    assetLoading: clamp(vector[0] ?? 0, -1, 1),
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function standardNormal(random: () => number): number {
  const u = Math.max(random(), 1e-9);
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export interface GbmInput {
  readonly spot: number;
  readonly annualisedVolatility: number;
  readonly drift: number;
  readonly takeProfitPct: number;
  readonly stopLossPct: number;
  readonly horizonYears: number;
  readonly steps: number;
  readonly paths: number;
  readonly seed: number;
}

/**
 * Simulasi GBM: S_T = S_0 * exp((mu - 0.5*sigma^2)*T + sigma*W_T).
 * Menghitung probabilitas menyentuh TP sebelum SL (bukan jaminan hasil).
 */
export function simulateGbmTouchProbabilities(input: GbmInput): GbmResult {
  const spot = input.spot;
  const paths = Math.max(1, Math.floor(input.paths));
  const steps = Math.max(1, Math.floor(input.steps));
  if (!(spot > 0)) {
    return { probTouchTP: 0, probTouchSL: 0, expectedReturn: 0, paths };
  }
  const sigma = clamp(input.annualisedVolatility, 0.01, 3);
  const mu = finiteOr(input.drift, 0);
  const dt = Math.max(input.horizonYears, 1e-8) / steps;
  const takeProfit = spot * (1 + Math.max(input.takeProfitPct, 1e-6));
  const stopLoss = spot * (1 - clamp(input.stopLossPct, 1e-6, 0.99));
  const random = mulberry32(input.seed);
  let tpCount = 0;
  let slCount = 0;
  let terminalSum = 0;
  for (let path = 0; path < paths; path += 1) {
    let price = spot;
    let hit = 0;
    for (let step = 0; step < steps; step += 1) {
      const shock = standardNormal(random);
      price *= Math.exp((mu - 0.5 * sigma * sigma) * dt + sigma * Math.sqrt(dt) * shock);
      if (price >= takeProfit) {
        hit = 1;
        break;
      }
      if (price <= stopLoss) {
        hit = -1;
        break;
      }
    }
    if (hit === 1) tpCount += 1;
    if (hit === -1) slCount += 1;
    terminalSum += price / spot - 1;
  }
  return {
    probTouchTP: tpCount / paths,
    probTouchSL: slCount / paths,
    expectedReturn: terminalSum / paths,
    paths,
  };
}

function erf(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * absolute);
  const polynomial =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
    t;
  return sign * (1 - polynomial * Math.exp(-absolute * absolute));
}

function normalCdf(value: number): number {
  return 0.5 * (1 + erf(value / Math.SQRT2));
}

function normalPdf(value: number): number {
  return Math.exp(-0.5 * value * value) / Math.sqrt(2 * Math.PI);
}

/** Synthetic Black-Scholes Greeks; sigma = Realised Volatility proxy. */
export function syntheticBlackScholesGreeks(input: {
  readonly spot: number;
  readonly sigma: number;
  readonly rate: number;
  readonly timeToExpiryYears: number;
}): BlackScholesGreeks {
  const spot = Math.max(input.spot, 1e-8);
  const strike = spot; // ATM synthetic option, bukan chain opsional asli.
  const sigma = clamp(input.sigma, 0.01, 3);
  const time = Math.max(input.timeToExpiryYears, 1e-6);
  const rate = finiteOr(input.rate, 0);
  const sqrtTime = Math.sqrt(time);
  const d1 = (Math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * time) / (sigma * sqrtTime);
  const d2 = d1 - sigma * sqrtTime;
  const discount = Math.exp(-rate * time);
  const pdf = normalPdf(d1);
  return {
    price: spot * normalCdf(d1) - strike * discount * normalCdf(d2),
    delta: normalCdf(d1),
    gamma: pdf / (spot * sigma * sqrtTime),
    vega: (spot * pdf * sqrtTime) / 100,
    theta: (-spot * pdf * sigma) / (2 * sqrtTime) - (rate * strike * discount * normalCdf(d2)) / 365,
    rho: (strike * time * discount * normalCdf(d2)) / 100,
  };
}

export interface MicrostructureConfig {
  readonly maxSpreadBps: number;
  readonly minBookLiquidityUsd: number;
}

export function computeMicrostructure(
  ticker: BookTicker | null,
  orderBook: OrderBook | null,
  config: MicrostructureConfig,
): MicrostructureDiagnostics {
  const empty: MicrostructureDiagnostics = {
    midPrice: 0,
    spreadAbs: 0,
    spreadBps: 0,
    spreadPass: false,
    bidDepthUsd: 0,
    askDepthUsd: 0,
    totalDepthUsd: 0,
    liquidityPass: false,
    imbalance: 0,
  };
  if (!ticker || !(ticker.bidPrice > 0) || !(ticker.askPrice > 0)) return empty;
  const midPrice = (ticker.bidPrice + ticker.askPrice) / 2;
  const spreadAbs = Math.max(0, ticker.askPrice - ticker.bidPrice);
  const spreadBps = midPrice > 0 ? (spreadAbs / midPrice) * 10_000 : 0;
  const spreadPass = Number.isFinite(spreadBps) && spreadBps <= config.maxSpreadBps;
  let bidDepthUsd = 0;
  let askDepthUsd = 0;
  if (orderBook) {
    for (const level of orderBook.bids) bidDepthUsd += level.price * level.qty;
    for (const level of orderBook.asks) askDepthUsd += level.price * level.qty;
  } else {
    bidDepthUsd = ticker.bidPrice * ticker.bidQty;
    askDepthUsd = ticker.askPrice * ticker.askQty;
  }
  const totalDepthUsd = bidDepthUsd + askDepthUsd;
  return {
    midPrice,
    spreadAbs,
    spreadBps,
    spreadPass,
    bidDepthUsd,
    askDepthUsd,
    totalDepthUsd,
    liquidityPass: Number.isFinite(totalDepthUsd) && totalDepthUsd >= config.minBookLiquidityUsd,
    imbalance: totalDepthUsd > 0 ? (bidDepthUsd - askDepthUsd) / totalDepthUsd : 0,
  };
}

// ---------------------------------------------------------------------------
// Feature derivation — dihitung sekali per evaluasi, dipakai semua formula
// ---------------------------------------------------------------------------

export function deriveFeatures(input: FormulaInput, config: EngineConfig): QuantFeatures {
  const timeframeMeta = TIMEFRAME_META[input.timeframe];
  const periodsPerYear = timeframeMeta.periodsPerYear;
  const closes = input.candles.map((candle) => candle.close).filter((value) => Number.isFinite(value) && value > 0);
  const lastPrice = lastOf(closes) ?? 0;
  const logReturns = logReturnsOf(closes);
  const realisedVolatility = sampleStdDevOf(logReturns);
  const annualisedVolatility = realisedVolatility * Math.sqrt(periodsPerYear);
  const logReturn = lastOf(logReturns) ?? 0;
  const returnZScore = zScoreLast(logReturns);
  const benchmarkReturns = logReturnsOf(
    input.benchmarkCandles.map((candle) => candle.close).filter((value) => Number.isFinite(value) && value > 0),
  );
  const alignedSize = Math.min(logReturns.length, benchmarkReturns.length);
  const assetAlignedReturns = logReturns.slice(0, alignedSize);
  const benchmarkAlignedReturns = benchmarkReturns.slice(0, alignedSize);
  const regression = linearRegressionOf(benchmarkAlignedReturns, assetAlignedReturns);
  const correlation = regression?.correlation ?? 0;
  const hedgeBeta = regression?.slope ?? 0;
  const spread: number[] = [];
  for (let i = 0; i < alignedSize; i += 1) {
    const assetReturn = assetAlignedReturns[i];
    const benchmarkReturn = benchmarkAlignedReturns[i];
    if (assetReturn === undefined || benchmarkReturn === undefined) continue;
    spread.push(assetReturn - hedgeBeta * benchmarkReturn);
  }
  const spreadZScore = zScoreLast(spread);
  const meanReversionWindow = closes.slice(-Math.max(8, Math.min(periodsPerYear, 96)));
  const sma = meanOf(meanReversionWindow);
  const meanReversionZ = sma > 0 && lastPrice > 0
    ? clamp((lastPrice - sma) / Math.max(sampleStdDevOf(meanReversionWindow), 1e-8), -8, 8)
    : 0;
  const priceRegression = linearRegressionOf(
    closes.slice(0, Math.max(2, closes.length - 1)),
    closes.slice(1),
  );
  const ouKappa = priceRegression ? Math.max(0, -priceRegression.slope) : 0;
  const ouHalfLife = ouKappa > 0 ? Math.LN2 / ouKappa : Number.POSITIVE_INFINITY;
  const spreadRegression = linearRegressionOf(
    spread.slice(0, Math.max(2, spread.length - 1)),
    spread.slice(1),
  );
  const spreadKappa = spreadRegression ? Math.max(0, -spreadRegression.slope) : 0;
  const spreadHalfLife = spreadKappa > 0 ? Math.LN2 / spreadKappa : Number.POSITIVE_INFINITY;
  const momentumWindow = logReturns.slice(-Math.max(5, Math.min(48, logReturns.length)));
  const rollingMomentum = momentumWindow.reduce((total, value) => total + value, 0);
  const sharpe = realisedVolatility > 0
    ? (meanOf(logReturns) / realisedVolatility) * Math.sqrt(periodsPerYear)
    : 0;
  let atrSum = 0;
  let atrCount = 0;
  for (let i = Math.max(1, input.candles.length - 14); i < input.candles.length; i += 1) {
    const candle = input.candles[i];
    const previous = input.candles[i - 1];
    if (!candle || !previous) continue;
    atrSum += Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previous.close),
      Math.abs(candle.low - previous.close),
    );
    atrCount += 1;
  }
  const atr = atrCount > 0 ? atrSum / atrCount : 0;
  const series: (readonly number[])[] = [logReturns, benchmarkAlignedReturns];
  const labels: string[] = [input.symbol, config.benchmarkSymbol];
  for (const [peerSymbol, peerCandles] of Object.entries(input.peerCandles)) {
    if (peerSymbol === input.symbol || peerSymbol === config.benchmarkSymbol) continue;
    const peerReturns = logReturnsOf(
      peerCandles.map((candle) => candle.close).filter((value) => Number.isFinite(value) && value > 0),
    );
    series.push(peerReturns.slice(0, alignedSize));
    labels.push(peerSymbol);
    if (series.length >= 8) break;
  }
  return {
    closes,
    logReturns,
    lastPrice,
    sampleStdDev: realisedVolatility,
    realisedVolatility,
    annualisedVolatility,
    periodsPerYear,
    logReturn,
    returnZScore,
    rollingMomentum,
    sharpe,
    sma,
    meanReversionZ,
    atr,
    benchmarkReturns,
    assetAlignedReturns,
    correlation,
    hedgeBeta,
    spread,
    spreadZScore,
    ouKappa,
    ouHalfLife,
    spreadKappa,
    spreadHalfLife,
    adfTStat: simplifiedAdfTStat(spread),
    covarianceMatrix: covarianceMatrixOf(series),
    seriesLabels: labels,
    microstructure: computeMicrostructure(input.ticker, input.orderBook, config),
  };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class QuantFormulaEngine {
  private readonly formulas = new Map<string, FormulaDefinition>();
  private readonly history = new Map<string, number[]>();
  private config: EngineConfig;

  public constructor(config: Partial<EngineConfig> = {}, registerDefaults = true) {
    this.config = { ...DEFAULT_ENGINE_CONFIG, ...config };
    if (registerDefaults) registerDefaultFormulas(this);
  }

  public getConfig(): EngineConfig {
    return this.config;
  }

  public setConfig(patch: Partial<EngineConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  /** Plugin registry: id unik, weight harus > 0. Melempar jika duplikat. */
  public registerFormula(definition: FormulaDefinition): void {
    if (typeof definition.id !== 'string' || definition.id.trim() === '') {
      throw new Error('FORMULA_ID_REQUIRED');
    }
    if (this.formulas.has(definition.id)) {
      throw new Error(`FORMULA_DUPLICATE:${definition.id}`);
    }
    if (!Number.isFinite(definition.weight) || definition.weight <= 0) {
      throw new Error(`FORMULA_WEIGHT_INVALID:${definition.id}`);
    }
    if (typeof definition.evaluate !== 'function') {
      throw new Error(`FORMULA_EVALUATE_REQUIRED:${definition.id}`);
    }
    this.formulas.set(definition.id, definition);
    this.history.set(definition.id, []);
  }

  public unregisterFormula(id: string): boolean {
    this.history.delete(id);
    return this.formulas.delete(id);
  }

  public listFormulas(): readonly FormulaDefinition[] {
    return [...this.formulas.values()];
  }

  public getHistory(id: string): readonly number[] {
    return this.history.get(id) ?? [];
  }

  public resetHistory(): void {
    for (const id of this.formulas.keys()) this.history.set(id, []);
  }

  public evaluateAll(input: FormulaInput): QuantSnapshot {
    const config = this.config;
    const features = deriveFeatures(input, config);
    const advanced = deriveAdvanced(features, config, input.now);
    const context: FormulaContext = { ...input, config, features, advanced };
    const results: FormulaResult[] = [];
    const categoryTotals: Record<FormulaCategory, number> = {
      return_momentum_volatility: 0,
      mean_reversion_statarb: 0,
      simulation_greeks_risk: 0,
    };
    const categoryCounts: Record<FormulaCategory, number> = {
      return_momentum_volatility: 0,
      mean_reversion_statarb: 0,
      simulation_greeks_risk: 0,
    };
    let weightedSum = 0;
    let weightTotal = 0;

    for (const definition of this.formulas.values()) {
      let raw: number | null = null;
      try {
        const value = definition.evaluate(context);
        if (typeof value === 'number' && Number.isFinite(value)) raw = value;
      } catch {
        raw = null; // plugin rusak tidak boleh menghentikan engine.
      }
      const previous = this.history.get(definition.id) ?? [];
      const window = [...previous, ...(raw === null ? [] : [raw])].slice(-Math.max(2, config.zWindow));
      this.history.set(definition.id, window);
      const normalized = raw === null ? 0 : Math.tanh(zScoreLast(window));
      results.push({
        id: definition.id,
        name: definition.name,
        category: definition.category,
        weight: definition.weight,
        raw,
        normalized,
        samples: window.length,
      });
      if (raw !== null) {
        categoryTotals[definition.category] += normalized;
        categoryCounts[definition.category] += 1;
        weightedSum += normalized * definition.weight;
        weightTotal += definition.weight;
      }
    }

    const categoryScores: Record<FormulaCategory, number> = {
      return_momentum_volatility: safeAverage(categoryTotals.return_momentum_volatility, categoryCounts.return_momentum_volatility),
      mean_reversion_statarb: safeAverage(categoryTotals.mean_reversion_statarb, categoryCounts.mean_reversion_statarb),
      simulation_greeks_risk: safeAverage(categoryTotals.simulation_greeks_risk, categoryCounts.simulation_greeks_risk),
    };
    const compositeAlphaScore = weightTotal > 0 ? clamp(weightedSum / weightTotal, -1, 1) : 0;
    const direction = compositeAlphaScore >= config.signalThreshold
      ? 'LONG'
      : compositeAlphaScore <= -config.signalThreshold
        ? 'SHORT'
        : 'NEUTRAL';

    return {
      symbol: input.symbol,
      timeframe: input.timeframe,
      compositeAlphaScore,
      categoryScores,
      formulas: results,
      diagnostics: {
        realisedVolatility: features.realisedVolatility,
        annualisedVolatility: features.annualisedVolatility,
        logReturn: features.logReturn,
        returnZScore: features.returnZScore,
        sharpe: features.sharpe,
        momentum: features.rollingMomentum,
        meanReversionZ: features.meanReversionZ,
        ouKappa: features.ouKappa,
        ouHalfLife: features.ouHalfLife,
        correlation: features.correlation,
        hedgeBeta: features.hedgeBeta,
        spreadZScore: features.spreadZScore,
        spreadHalfLife: features.spreadHalfLife,
        adfTStat: features.adfTStat,
        probTouchTP: advanced.gbm.probTouchTP,
        probTouchSL: advanced.gbm.probTouchSL,
        kellyFraction: advanced.kellyFraction,
        atr: features.atr,
        greeks: advanced.greeks,
        pca: advanced.pca,
        microstructure: features.microstructure,
      },
      direction,
      evaluatedAt: input.now,
      paperOnly: true,
      liveTrading: false,
    };
  }
}

function safeAverage(total: number, count: number): number {
  return count > 0 ? clamp(total / count, -1, 1) : 0;
}

function deriveAdvanced(
  features: QuantFeatures,
  config: EngineConfig,
  now: number,
): AdvancedMetrics {
  const horizonYears = clamp(config.monteCarloHorizonBars / Math.max(features.periodsPerYear, 1), 1e-8, 1);
  const drift = clamp(features.rollingMomentum * features.periodsPerYear * 0.02, -2, 2);
  const gbm = simulateGbmTouchProbabilities({
    spot: features.lastPrice,
    annualisedVolatility: features.annualisedVolatility,
    drift,
    takeProfitPct: config.takeProfitPct,
    stopLossPct: config.stopLossPct,
    horizonYears,
    steps: config.monteCarloSteps,
    paths: config.monteCarloPaths,
    seed: (config.seed ^ Math.floor(now)) >>> 0,
  });
  const greeks = syntheticBlackScholesGreeks({
    spot: features.lastPrice > 0 ? features.lastPrice : 1,
    sigma: features.annualisedVolatility,
    rate: config.riskFreeRate,
    timeToExpiryYears: 30 / 365,
  });
  const pca = principalComponentOf(features.covarianceMatrix, config.seed);
  const payoffRatio = config.stopLossPct > 0 ? config.takeProfitPct / config.stopLossPct : 2;
  const rawKelly = gbm.probTouchTP - (1 - gbm.probTouchTP) / Math.max(payoffRatio, 0.01);
  return {
    gbm,
    greeks,
    pca,
    kellyFraction: clamp(rawKelly, 0, config.kellyCap),
  };
}

// ---------------------------------------------------------------------------
// Default formula registry — 20 rumus, semua plugin via registerFormula()
// ---------------------------------------------------------------------------

export function registerDefaultFormulas(engine: QuantFormulaEngine): void {
  const add = (
    id: string,
    name: string,
    category: FormulaCategory,
    weight: number,
    evaluate: (context: FormulaContext) => number | null,
  ): void => engine.registerFormula({ id, name, category, weight, evaluate });

  // A. Return, Momentum & Volatilitas ------------------------------------
  add('log_return', 'Log Return r_t = ln(P_t/P_t-1)', 'return_momentum_volatility', 1.0,
    (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.logReturn : null);
  add('return_zscore', 'Z-Score Return', 'return_momentum_volatility', 1.1,
    (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.returnZScore : null);
  add('sample_stddev', 'Sample Standard Deviation', 'return_momentum_volatility', 0.8,
    (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.sampleStdDev : null);
  add('realised_volatility', 'Annualised Realised Volatility σ_RV', 'return_momentum_volatility', 1.0,
    (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.annualisedVolatility : null);
  add('rolling_momentum', 'Rolling Momentum', 'return_momentum_volatility', 1.2,
    (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.rollingMomentum : null);
  add('sharpe_ratio', 'Rolling Sharpe Ratio', 'return_momentum_volatility', 1.1,
    (ctx) => ctx.features.logReturns.length >= ctx.config.minSamples ? ctx.features.sharpe : null);

  // B. Mean Reversion & Statistical Arbitrage vs BTCUSDT -----------------
  add('mean_reversion_zscore', 'Mean Reversion Z-Score vs SMA (terbalik)', 'mean_reversion_statarb', 1.2,
    (ctx) => ctx.features.closes.length >= ctx.config.minSamples ? -ctx.features.meanReversionZ : null);
  add('ornstein_uhlenbeck_kappa', 'Ornstein-Uhlenbeck κ (AR(1))', 'mean_reversion_statarb', 0.9,
    (ctx) => ctx.features.closes.length >= ctx.config.minSamples ? ctx.features.ouKappa : null);
  add('pearson_correlation', 'Pearson Correlation r vs Benchmark', 'mean_reversion_statarb', 0.8,
    (ctx) => ctx.features.assetAlignedReturns.length >= ctx.config.minSamples ? ctx.features.correlation : null);
  add('hedge_ratio_beta', 'Hedge Ratio β (OLS)', 'mean_reversion_statarb', 0.8,
    (ctx) => ctx.features.assetAlignedReturns.length >= ctx.config.minSamples ? ctx.features.hedgeBeta : null);
  add('pair_spread', 'Pair Spread S_t = Y_t − β·X_t', 'mean_reversion_statarb', 0.7,
    (ctx) => ctx.features.spread.length >= ctx.config.minSamples ? -zScoreLast(ctx.features.spread) : null);
  add('spread_zscore', 'Spread Z-Score (terbalik)', 'mean_reversion_statarb', 1.3,
    (ctx) => ctx.features.spread.length >= ctx.config.minSamples ? -ctx.features.spreadZScore : null);
  add('spread_half_life', 'Half-Life Mean Reversion Spread', 'mean_reversion_statarb', 1.0,
    (ctx) => ctx.features.spread.length >= ctx.config.minSamples && Number.isFinite(ctx.features.spreadHalfLife)
      ? -clamp(ctx.features.spreadHalfLife, 0, 100)
      : null);
  add('adf_tstat', 'Simplified ADF t-statistic (stasioneritas)', 'mean_reversion_statarb', 1.0,
    (ctx) => ctx.features.spread.length >= ctx.config.minSamples ? -ctx.features.adfTStat : null);

  // C. Simulasi, Aljabar Linear, Greeks & Risk ----------------------------
  add('gbm_touch_probability', 'Monte Carlo GBM P(TP) − P(SL)', 'simulation_greeks_risk', 1.4,
    (ctx) => ctx.features.lastPrice > 0 ? ctx.advanced.gbm.probTouchTP - ctx.advanced.gbm.probTouchSL : null);
  add('pca_market_factor', 'Power-Iteration PCA Market Factor', 'simulation_greeks_risk', 0.9,
    (ctx) => ctx.features.covarianceMatrix.length >= 2
      ? ctx.advanced.pca.assetLoading * ctx.advanced.pca.explainedVariance
      : null);
  add('black_scholes_greeks', 'Synthetic Black-Scholes Delta (σ_RV)', 'simulation_greeks_risk', 1.0,
    (ctx) => ctx.features.lastPrice > 0 ? ctx.advanced.greeks.delta : null);
  add('bid_ask_spread_filter', 'Microstructure: Bid-Ask Spread Filter', 'simulation_greeks_risk', 1.5,
    (ctx) => ctx.features.microstructure.spreadPass
      ? 1 - clamp(ctx.features.microstructure.spreadBps / Math.max(ctx.config.maxSpreadBps, 1e-6), 0, 1)
      : -1);
  add('orderbook_liquidity', 'Microstructure: Orderbook Liquidity', 'simulation_greeks_risk', 1.4,
    (ctx) => ctx.features.microstructure.liquidityPass
      ? clamp(ctx.features.microstructure.totalDepthUsd / Math.max(ctx.config.minBookLiquidityUsd, 1), 0, 1)
      : -1);
  add('fractional_kelly', 'Fractional Kelly Position Sizing', 'simulation_greeks_risk', 1.0,
    (ctx) => ctx.features.lastPrice > 0
      ? ctx.advanced.kellyFraction * Math.sign(ctx.advanced.gbm.probTouchTP - ctx.advanced.gbm.probTouchSL)
      : null);
}

export function createDefaultEngine(config: Partial<EngineConfig> = {}): QuantFormulaEngine {
  return new QuantFormulaEngine(config, true);
}
