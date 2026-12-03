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

/**
 * Peran formula. SIGNAL dan RET menyumbang arah; RISK_FILTER hanya mengatur
 * kekuatan sinyal (gate) dan TIDAK pernah memicu arah secara buta.
 */
export type FormulaRole = 'SIGNAL' | 'RISK_FILTER' | 'RET' | 'SIZING';
export type FormulaSource = 'market' | 'proxy_ohlcv';

export type TimeframeId = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export interface TimeframeMeta {
  readonly binanceInterval: string;
  readonly periodsPerYear: number;
  readonly label: string;
}

export const TIMEFRAMES: readonly TimeframeId[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

export const TIMEFRAME_META: Readonly<Record<TimeframeId, TimeframeMeta>> = {
  M5: { binanceInterval: '5m', periodsPerYear: 365 * 24 * 12, label: '5 Menit' },
  M15: { binanceInterval: '15m', periodsPerYear: 365 * 24 * 4, label: '15 Menit' },
  M30: { binanceInterval: '30m', periodsPerYear: 365 * 24 * 2, label: '30 Menit' },
  H1: { binanceInterval: '1h', periodsPerYear: 365 * 24, label: '1 Jam' },
  H4: { binanceInterval: '4h', periodsPerYear: 365 * 6, label: '4 Jam' },
  D1: { binanceInterval: '1d', periodsPerYear: 365, label: 'Harian' },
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

export interface OrderBookHistoryPoint {
  readonly timestamp: number;
  readonly orderBook: OrderBook;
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
  /** Target annualised volatility used only by SIZING research evaluators. */
  readonly targetAnnualVolatility: number;
  /** Risk-aversion coefficient for long-only Markowitz research sizing. */
  readonly portfolioRiskAversion: number;
  /** Jumlah trial backtest untuk Deflated Sharpe; caller wajib mengisi jumlah riil bila tersedia. */
  readonly backtestTrialCount: number;
  /** Lantai CPPI sebagai fraksi equity awal. */
  readonly cppiFloorFraction: number;
  /** Pengganda cushion CPPI. */
  readonly cppiMultiplier: number;
  /** Fixed Ratio: kenaikan equity per unit sebagai fraksi equity awal. */
  readonly fixedRatioDeltaFraction: number;
  /** Jumlah slice TWAP untuk fraksi eksekusi riset. */
  readonly twapSlices: number;
  /** Fraction of equity risked at the configured ATR stop distance. */
  readonly riskBudgetFraction: number;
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
  targetAnnualVolatility: 0.2,
  portfolioRiskAversion: 3,
  backtestTrialCount: 100,
  cppiFloorFraction: 0.9,
  cppiMultiplier: 3,
  fixedRatioDeltaFraction: 0.1,
  twapSlices: 10,
  riskBudgetFraction: 0.01,
  signalThreshold: 0.65,
  seed: 0x4e455855,
};

/** Input data pasar yang dikirim caller (feeder) ke engine. */
export interface FundingRatePoint { readonly timestamp: number; readonly rate: number; }
export interface OpenInterestPoint { readonly timestamp: number; readonly value: number; }
export interface LongShortRatioPoint { readonly timestamp: number; readonly ratio: number; }
export interface DerivativesSnapshot {
  readonly fundingRates: readonly FundingRatePoint[];
  readonly openInterest: readonly OpenInterestPoint[];
  readonly longShortRatios: readonly LongShortRatioPoint[];
  readonly updatedAt: number;
}

export interface TradePrint {
  readonly id: number;
  readonly timestamp: number;
  readonly price: number;
  readonly quantity: number;
  /** Binance aggTrade flag: true means buyer is maker (aggressor is seller). */
  readonly isBuyerMaker: boolean;
}

export interface EquityPoint {
  readonly timestamp: number;
  readonly equity: number;
}

export interface PaperTradeOutcome {
  readonly pnlUsd: number;
  readonly pnlPctOnMargin: number;
  readonly marginUsd: number;
  readonly openedAt: number;
  readonly closedAt: number;
}

export interface FormulaInput {
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly candles: readonly Candle[];
  readonly benchmarkCandles: readonly Candle[];
  readonly ticker: BookTicker | null;
  readonly orderBook: OrderBook | null;
  /** Recent timestamped depth snapshots; absent means historical OB formulas are unavailable. */
  readonly orderBookHistory?: readonly OrderBookHistoryPoint[];
  /** Pasangan lain pada timeframe yang sama, untuk kovariansi/PCA. */
  readonly peerCandles: Readonly<Record<string, readonly Candle[]>>;
  /** Strategy-level mark-to-market equity; never inferred from the underlying asset price. */
  readonly equityCurve?: readonly EquityPoint[];
  /** Closed simulated-paper trades only; absent means trade-statistic formulas are unavailable. */
  readonly paperTradeHistory?: readonly PaperTradeOutcome[];
  /** Recent timestamped Binance aggregate trades; absent means trade-dependent formulas are unavailable. */
  readonly trades?: readonly TradePrint[];
  /** Public Binance USDM derivatives history; missing series means related formulas are unavailable. */
  readonly derivatives?: DerivativesSnapshot;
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
  readonly volumes: readonly number[];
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
  /** Default 'SIGNAL' bila tidak ditentukan (kompatibel dengan plugin lama). */
  readonly role?: FormulaRole;
  /** Harus murni: tidak boleh fetch / menulis state / melempar error. */
  readonly evaluate: (context: FormulaContext) => number | null;
  /** Provenance hasil: market = data teramati; proxy_ohlcv = simulasi dari RET/OHLCV. */
  readonly source?: FormulaSource | undefined;
  /** Model simulasi harus ditandai eksplisit agar tidak disamakan dengan data produksi. */
  readonly isSimulated?: boolean | undefined;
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
  readonly role: FormulaRole;
  readonly weight: number;
  readonly raw: number | null;
  /** SIGNAL/RET: [-1, +1]. RISK_FILTER/SIZING: [0, 1]; SIZING is a separate fractional suggestion, never alpha. */
  readonly normalized: number;
  readonly samples: number;
  readonly source: FormulaSource;
  readonly isSimulated: boolean;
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
  /** Rata-rata skor per peran; RISK_FILTER memakai skala [0, 1]. */
  readonly roleScores: Readonly<Record<FormulaRole, number>>;
  /** 0..1 dari ADX/DMI; 1 bila tidak ada RISK_FILTER terdaftar. */
  readonly riskFilterStrength: number;
  /** Weighted suggested capital fraction from SIZING plugins; 0 when none. Not an order instruction. */
  readonly sizingScore: number;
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
  const volumes = input.candles.map((candle) => candle.volume).filter((value) => Number.isFinite(value) && value > 0);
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
    volumes,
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
    const roleTotals: Record<FormulaRole, number> = { SIGNAL: 0, RISK_FILTER: 0, RET: 0, SIZING: 0 };
    const roleCounts: Record<FormulaRole, number> = { SIGNAL: 0, RISK_FILTER: 0, RET: 0, SIZING: 0 };
    let directionSum = 0;
    let directionWeight = 0;
    let riskSum = 0;
    let riskWeight = 0;
    let sizingSum = 0;
    let sizingWeight = 0;

    for (const definition of this.formulas.values()) {
      let raw: number | null = null;
      try {
        const value = definition.evaluate(context);
        if (typeof value === 'number' && Number.isFinite(value)) raw = value;
      } catch {
        raw = null; // plugin rusak tidak boleh menghentikan engine.
      }
      const role: FormulaRole = definition.role ?? 'SIGNAL';
      const previous = this.history.get(definition.id) ?? [];
      const window = [...previous, ...(raw === null ? [] : [raw])].slice(-Math.max(2, config.zWindow));
      this.history.set(definition.id, window);
      // RISK_FILTER sudah berupa kekuatan [0,1]; jangan di-Z-scorekan menjadi negatif.
      const normalized = raw === null
        ? 0
        : role === 'RISK_FILTER' || role === 'SIZING'
          ? clamp(raw, 0, 1)
          : Math.tanh(zScoreLast(window));
      results.push({
        id: definition.id,
        name: definition.name,
        category: definition.category,
        role,
        weight: definition.weight,
        raw,
        normalized,
        samples: window.length,
        source: definition.source ?? 'market',
        isSimulated: definition.isSimulated === true,
      });
      if (raw !== null) {
        categoryTotals[definition.category] += normalized;
        categoryCounts[definition.category] += 1;
        roleTotals[role] += normalized;
        roleCounts[role] += 1;
        if (role === 'RISK_FILTER') {
          // Filter risiko tidak masuk ke penjumlahan arah; ia hanya menguatkan/melemahkan.
          riskSum += normalized * definition.weight;
          riskWeight += definition.weight;
        } else if (role === 'SIZING') {
          // Position sizing terpisah dari alpha; tidak boleh mengubah arah atau risk gate.
          sizingSum += normalized * definition.weight;
          sizingWeight += definition.weight;
        } else {
          directionSum += normalized * definition.weight;
          directionWeight += definition.weight;
        }
      }
    }

    const categoryScores: Record<FormulaCategory, number> = {
      return_momentum_volatility: safeAverage(categoryTotals.return_momentum_volatility, categoryCounts.return_momentum_volatility),
      mean_reversion_statarb: safeAverage(categoryTotals.mean_reversion_statarb, categoryCounts.mean_reversion_statarb),
      simulation_greeks_risk: safeAverage(categoryTotals.simulation_greeks_risk, categoryCounts.simulation_greeks_risk),
    };
    const roleScores: Record<FormulaRole, number> = {
      SIGNAL: safeAverage(roleTotals.SIGNAL, roleCounts.SIGNAL),
      RISK_FILTER: safeAverage(roleTotals.RISK_FILTER, roleCounts.RISK_FILTER),
      RET: safeAverage(roleTotals.RET, roleCounts.RET),
      SIZING: safeAverage(roleTotals.SIZING, roleCounts.SIZING),
    };
    const sizingScore = sizingWeight > 0 ? clamp(sizingSum / sizingWeight, 0, 1) : 0;
    const riskFilterStrength = riskWeight > 0 ? clamp(riskSum / riskWeight, 0, 1) : 1;
    // Gate 0.5..1: tren lemah meredam sinyal, tidak membalik arah.
    const riskGate = 0.5 + 0.5 * riskFilterStrength;
    const rawComposite = directionWeight > 0 ? clamp(directionSum / directionWeight, -1, 1) : 0;
    const compositeAlphaScore = clamp(rawComposite * riskGate, -1, 1);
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
      roleScores,
      riskFilterStrength,
      sizingScore,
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

  registerBatch1Formulas(engine);
  registerBatch2Formulas(engine);
  registerBatch3Formulas(engine);
  registerBatch4Formulas(engine);
  registerBatch5Formulas(engine);
  registerBatch6Formulas(engine);
  registerBatch7Formulas(engine);
  registerBatch8Formulas(engine);
  registerBatch9Formulas(engine);
  registerBatch10Formulas(engine);
  registerBatch11Formulas(engine);
  registerBatch12Formulas(engine);
  registerBatch13Formulas(engine);
  registerBatch14Formulas(engine);
  registerBatch15Formulas(engine);
  registerBatch16Formulas(engine);
  registerBatch17Formulas(engine);
  registerBatch18Formulas(engine);
  registerBatch19Formulas(engine);
  registerBatch20Formulas(engine);
  registerBatch21Formulas(engine);
  registerBatch22Formulas(engine);
  registerBatch23Formulas(engine);
  registerBatch24Formulas(engine);
  registerBatch25Formulas(engine);
}

// ---------------------------------------------------------------------------
// Batch 1 — 33 formula teknikal (SIGNAL / RISK_FILTER / RET)
//
// Guardrail wajib tiap formula: jumlah data minimum, buang NaN/Infinity,
// pembagian melalui guardedDivide(), dan skor akhir dibatasi [-1,+1]
// (RISK_FILTER [0,1]). Tidak ada fetch, state write, atau order path.
// ---------------------------------------------------------------------------

interface OhlcvSeries {
  readonly opens: readonly number[];
  readonly highs: readonly number[];
  readonly lows: readonly number[];
  readonly closes: readonly number[];
  readonly volumes: readonly number[];
  readonly typical: readonly number[];
  readonly midpoint: readonly number[];
}

interface BatchFormula {
  readonly id: string;
  readonly name: string;
  readonly role: FormulaRole;
  readonly weight: number;
  readonly evaluate: (context: FormulaContext) => number | null;
  readonly source?: FormulaSource;
  readonly isSimulated?: boolean;
}

function isFiniteSeries(values: readonly number[]): boolean {
  for (const value of values) if (!Number.isFinite(value)) return false;
  return true;
}

/** Membersihkan candle cacat sebelum dipakai rumus apa pun. */
function ohlcvSeries(ctx: FormulaContext): OhlcvSeries | null {
  if (ctx.candles.length < ctx.config.minSamples) return null;
  const opens: number[] = [];
  const highs: number[] = [];
  const lows: number[] = [];
  const closes: number[] = [];
  const volumes: number[] = [];
  const typical: number[] = [];
  const midpoint: number[] = [];
  for (const candle of ctx.candles) {
    if (!isFiniteSeries([candle.open, candle.high, candle.low, candle.close, candle.volume])) continue;
    if (!(candle.close > 0) || !(candle.high >= candle.low) || candle.volume < 0) continue;
    const typicalValue = (candle.high + candle.low + candle.close) / 3;
    const midpointValue = (candle.high + candle.low) / 2;
    if (!Number.isFinite(typicalValue) || !Number.isFinite(midpointValue)) continue;
    opens.push(candle.open);
    highs.push(candle.high);
    lows.push(candle.low);
    closes.push(candle.close);
    volumes.push(candle.volume);
    typical.push(typicalValue);
    midpoint.push(midpointValue);
  }
  if (closes.length < ctx.config.minSamples) return null;
  return { opens, highs, lows, closes, volumes, typical, midpoint };
}

/** Menolak NaN/Infinity dan pembagi nol; mengembalikan null bila tidak aman. */
function guardedDivide(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (Math.abs(denominator) < 1e-12) return null;
  const result = numerator / denominator;
  return Number.isFinite(result) ? result : null;
}

/** Skor arah/momentum selalu berada di [-1, +1]. */
function bounded(numerator: number, denominator: number): number | null {
  const ratio = guardedDivide(numerator, denominator);
  return ratio === null ? null : clamp(ratio, -1, 1);
}

function priceScale(ctx: FormulaContext, series: OhlcvSeries): number | null {
  const atr = Number.isFinite(ctx.features.atr) && ctx.features.atr > 0
    ? ctx.features.atr
    : sampleStdDevOf(series.closes);
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

function smaOf(values: readonly number[], period: number): number | null {
  if (!(period > 0) || values.length < period) return null;
  const window = values.slice(-period);
  if (!isFiniteSeries(window)) return null;
  return meanOf(window);
}

function wmaOf(values: readonly number[], period: number): number | null {
  if (!(period > 0) || values.length < period) return null;
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < period; i += 1) {
    const value = values[values.length - period + i];
    if (value === undefined || !Number.isFinite(value)) return null;
    const weight = period - i;
    weighted += value * weight;
    total += weight;
  }
  return guardedDivide(weighted, total);
}

function emaOf(values: readonly number[], period: number): number[] | null {
  if (!(period > 0) || values.length < period) return null;
  const alpha = 2 / (period + 1);
  let previous = meanOf(values.slice(0, period));
  if (!Number.isFinite(previous)) return null;
  const result: number[] = [previous];
  for (let i = period; i < values.length; i += 1) {
    const value = values[i];
    if (value === undefined) return null;
    previous = alpha * value + (1 - alpha) * previous;
    if (!Number.isFinite(previous)) return null;
    result.push(previous);
  }
  return result;
}

function lastValue(values: readonly number[] | null): number | null {
  if (!values || values.length === 0) return null;
  const value = values[values.length - 1];
  return value !== undefined && Number.isFinite(value) ? value : null;
}

function rollingMean(values: readonly number[], period: number): number[] | null {
  if (!(period > 0) || values.length < period) return null;
  const result: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (value === undefined || !Number.isFinite(value)) return null;
    sum += value;
    if (i >= period) {
      const old = values[i - period];
      if (old === undefined) return null;
      sum -= old;
    }
    if (i >= period - 1) {
      const mean = sum / period;
      if (!Number.isFinite(mean)) return null;
      result.push(mean);
    }
  }
  return result;
}

function trueRanges(series: OhlcvSeries): number[] | null {
  const ranges: number[] = [];
  for (let i = 1; i < series.closes.length; i += 1) {
    const high = series.highs[i];
    const low = series.lows[i];
    const previousClose = series.closes[i - 1];
    if (high === undefined || low === undefined || previousClose === undefined) return null;
    ranges.push(Math.max(
      high - low,
      Math.abs(high - previousClose),
      Math.abs(low - previousClose),
    ));
  }
  return isFiniteSeries(ranges) ? ranges : null;
}

function wilderSum(values: readonly number[], period: number): number[] | null {
  if (!(period > 0) || values.length < period) return null;
  let sum = 0;
  for (let i = 0; i < period; i += 1) {
    const value = values[i];
    if (value === undefined || !Number.isFinite(value)) return null;
    sum += value;
  }
  const result: number[] = [sum];
  for (let i = period; i < values.length; i += 1) {
    const value = values[i];
    if (value === undefined || !Number.isFinite(value)) return null;
    sum = sum - sum / period + value;
    if (!Number.isFinite(sum)) return null;
    result.push(sum);
  }
  return result;
}

function rsiSeries(values: readonly number[], period: number): number[] | null {
  if (values.length < period + 2) return null;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < values.length; i += 1) {
    const current = values[i];
    const previous = values[i - 1];
    if (current === undefined || previous === undefined) return null;
    const change = current - previous;
    gains.push(change > 0 ? change : 0);
    losses.push(change < 0 ? -change : 0);
  }
  const gainSums = wilderSum(gains, period);
  const lossSums = wilderSum(losses, period);
  if (!gainSums || !lossSums) return null;
  const result: number[] = [];
  for (let i = 0; i < gainSums.length; i += 1) {
    const avgGain = (gainSums[i] ?? 0) / period;
    const avgLoss = (lossSums[i] ?? 0) / period;
    const ratio = guardedDivide(avgGain, avgLoss);
    const rsi = ratio === null
      ? avgGain > 0 ? 100 : 50
      : clamp(100 - 100 / (1 + ratio), 0, 100);
    if (!Number.isFinite(rsi)) return null;
    result.push(rsi);
  }
  return result;
}

/** ROC dalam persen, sejajar dengan input mulai indeks `period`. */
function rocSeries(values: readonly number[], period: number): number[] | null {
  if (!(period > 0) || values.length < period + 1) return null;
  const result: number[] = [];
  for (let i = period; i < values.length; i += 1) {
    const current = values[i];
    const previous = values[i - period];
    if (current === undefined || previous === undefined || previous <= 0) return null;
    const ratio = guardedDivide(current, previous);
    if (ratio === null) return null;
    result.push((ratio - 1) * 100);
  }
  return result;
}

function extremeOf(values: readonly number[], period: number, pickHigh: boolean): number | null {
  if (!(period > 0) || values.length < period) return null;
  const window = values.slice(-period);
  if (!isFiniteSeries(window)) return null;
  let best = pickHigh ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  for (const value of window) best = pickHigh ? Math.max(best, value) : Math.min(best, value);
  return Number.isFinite(best) ? best : null;
}

const BATCH1_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'sma_signal', name: 'Simple Moving Average (SMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 1) return null;
      const price = lastOf(s.closes);
      const average = smaOf(s.closes, period);
      const scale = priceScale(ctx, s);
      if (price === undefined || average === null || scale === null) return null;
      return bounded(price - average, scale);
    },
  },
  {
    id: 'ema_signal', name: 'Exponential Moving Average (EMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 2) return null;
      const price = lastOf(s.closes);
      const line = emaOf(s.closes, period);
      const scale = priceScale(ctx, s);
      const ema = lastValue(line);
      if (price === undefined || ema === null || scale === null) return null;
      return bounded(price - ema, scale);
    },
  },
  {
    id: 'wma_signal', name: 'Weighted Moving Average (WMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 1) return null;
      const price = lastOf(s.closes);
      const average = wmaOf(s.closes, period);
      const scale = priceScale(ctx, s);
      if (price === undefined || average === null || scale === null) return null;
      return bounded(price - average, scale);
    },
  },
  {
    id: 'dema_signal', name: 'Double EMA (DEMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 4) return null;
      const first = emaOf(s.closes, period);
      const second = emaOf(first ?? [], period);
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      const e1 = lastValue(first);
      const e2 = lastValue(second);
      if (price === undefined || e1 === null || e2 === null || scale === null) return null;
      return bounded(price - (2 * e1 - e2), scale);
    },
  },
  {
    id: 'tema_signal', name: 'Triple EMA (TEMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 10) return null;
      const first = emaOf(s.closes, period);
      const second = emaOf(first ?? [], period);
      const third = emaOf(second ?? [], period);
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      const e1 = lastValue(first);
      const e2 = lastValue(second);
      const e3 = lastValue(third);
      if (price === undefined || e1 === null || e2 === null || e3 === null || scale === null) return null;
      return bounded(price - (3 * e1 - 3 * e2 + e3), scale);
    },
  },
  {
    id: 'hma_signal', name: 'Hull Moving Average (HMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      const root = Math.round(Math.sqrt(period));
      if (!s || s.closes.length < period + root) return null;
      const raw: number[] = [];
      for (let index = s.closes.length - root; index < s.closes.length; index += 1) {
        const half = wmaOf(s.closes.slice(0, index + 1), period / 2);
        const full = wmaOf(s.closes.slice(0, index + 1), period);
        if (half === null || full === null) return null;
        raw.push(2 * half - full);
      }
      const price = lastOf(s.closes);
      const hma = wmaOf(raw, root);
      const scale = priceScale(ctx, s);
      if (price === undefined || hma === null || scale === null) return null;
      return bounded(price - hma, scale);
    },
  },
  {
    id: 'kama_signal', name: 'Kaufman Adaptive MA (KAMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 1) return null;
      let kama = meanOf(s.closes.slice(0, period));
      if (!Number.isFinite(kama)) return null;
      for (let index = period; index < s.closes.length; index += 1) {
        const window = s.closes.slice(index - period + 1, index + 1);
        const price = s.closes[index];
        if (price === undefined || !isFiniteSeries(window)) return null;
        let volatility = 0;
        for (let i = 1; i < window.length; i += 1) {
          const current = window[i];
          const previous = window[i - 1];
          if (current === undefined || previous === undefined) return null;
          volatility += Math.abs(current - previous);
        }
        const direction = Math.abs((window[window.length - 1] ?? 0) - (window[0] ?? 0));
        const efficiency = guardedDivide(direction, volatility);
        if (efficiency === null) return null;
        const alpha = Math.pow(clamp(efficiency, 0, 1) * (2 / (period + 1)), 2);
        kama += alpha * (price - kama);
        if (!Number.isFinite(kama)) return null;
      }
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      if (price === undefined || scale === null) return null;
      return bounded(price - kama, scale);
    },
  },
  {
    id: 'vwma_signal', name: 'Volume-Weighted MA (VWMA)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const prices = s.closes.slice(-period);
      const volumes = s.volumes.slice(-period);
      if (!isFiniteSeries(prices) || !isFiniteSeries(volumes)) return null;
      let weighted = 0;
      let volumeSum = 0;
      for (let i = 0; i < period; i += 1) {
        const price = prices[i];
        const volume = volumes[i];
        if (price === undefined || volume === undefined) return null;
        weighted += price * volume;
        volumeSum += volume;
      }
      const average = guardedDivide(weighted, volumeSum);
      const last = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      if (average === null || last === undefined || scale === null) return null;
      return bounded(last - average, scale);
    },
  },
  {
    id: 'macd_signal', name: 'MACD', role: 'SIGNAL', weight: 1.1,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 37) return null;
      const fast = emaOf(s.closes, 12);
      const slow = emaOf(s.closes, 26);
      if (!fast || !slow) return null;
      const offset = fast.length - slow.length;
      const macd: number[] = [];
      for (let i = 0; i < slow.length; i += 1) {
        const f = fast[offset + i];
        const l = slow[i];
        if (f === undefined || l === undefined) return null;
        macd.push(f - l);
      }
      const signalLine = emaOf(macd, 9);
      const macdLast = lastValue(macd);
      const signalLast = lastValue(signalLine);
      const scale = priceScale(ctx, s);
      if (macdLast === null || signalLast === null || scale === null) return null;
      return bounded(macdLast - signalLast, scale);
    },
  },
  {
    id: 'ppo_signal', name: 'Percentage Price Oscillator (PPO)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 28) return null;
      const fast = lastValue(emaOf(s.closes, 12));
      const slow = lastValue(emaOf(s.closes, 26));
      if (fast === null || slow === null) return null;
      const ratio = guardedDivide(fast - slow, slow);
      if (ratio === null) return null;
      return bounded(ratio * 100, 5);
    },
  },
  {
    id: 'adx_dmi_risk_filter', name: 'ADX / Directional Movement Index (DMI)', role: 'RISK_FILTER', weight: 1.4,
    evaluate: (ctx) => {
      const period = 14;
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < period * 2 + 1) return null;
      const ranges = trueRanges(s);
      if (!ranges || ranges.length < period * 2) return null;
      const plusMoves: number[] = [];
      const minusMoves: number[] = [];
      for (let i = 1; i < s.closes.length; i += 1) {
        const high = s.highs[i];
        const previousHigh = s.highs[i - 1];
        const low = s.lows[i];
        const previousLow = s.lows[i - 1];
        if (high === undefined || previousHigh === undefined || low === undefined || previousLow === undefined) return null;
        const up = high - previousHigh;
        const down = previousLow - low;
        plusMoves.push(up > down && up > 0 ? up : 0);
        minusMoves.push(down > up && down > 0 ? down : 0);
      }
      const plusSums = wilderSum(plusMoves, period);
      const minusSums = wilderSum(minusMoves, period);
      const rangeSums = wilderSum(ranges, period);
      if (!plusSums || !minusSums || !rangeSums) return null;
      const dx: number[] = [];
      for (let i = 0; i < rangeSums.length; i += 1) {
        const totalRange = rangeSums[i];
        const plus = plusSums[i];
        const minus = minusSums[i];
        if (totalRange === undefined || plus === undefined || minus === undefined || !(totalRange > 0)) continue;
        const plusDi = guardedDivide(100 * plus, totalRange);
        const minusDi = guardedDivide(100 * minus, totalRange);
        if (plusDi === null || minusDi === null) continue;
        const movement = guardedDivide(
          100 * Math.abs(plusDi - minusDi),
          plusDi + minusDi,
        );
        if (movement !== null) dx.push(movement);
      }
      if (dx.length < period) return null;
      const adx = meanOf(dx.slice(-period));
      return Number.isFinite(adx) ? clamp(adx / 50, 0, 1) : null;
    },
  },
  {
    id: 'aroon_signal', name: 'Aroon Indicator', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 25;
      if (!s || s.closes.length < period + 1) return null;
      const highs = s.highs.slice(-period);
      const lows = s.lows.slice(-period);
      if (highs.length !== period || lows.length !== period) return null;
      let highIndex = 0;
      let lowIndex = 0;
      for (let i = 1; i < period; i += 1) {
        const high = highs[i];
        const low = lows[i];
        if (high !== undefined && high >= (highs[highIndex] ?? Number.NEGATIVE_INFINITY)) highIndex = i;
        if (low !== undefined && low <= (lows[lowIndex] ?? Number.POSITIVE_INFINITY)) lowIndex = i;
      }
      // Aroon Up/Down dinormalisasi ke [-1,+1]; indicators terbaru = +1.
      const up = (highIndex + 1) / period;
      const down = (lowIndex + 1) / period;
      return clamp(up - down, -1, 1);
    },
  },
  {
    id: 'parabolic_sar_signal', name: 'Parabolic SAR', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 30) return null;
      const firstOpen = s.opens[0];
      const firstHigh = s.highs[0];
      const firstLow = s.lows[0];
      const firstClose = s.closes[0];
      if (firstOpen === undefined || firstHigh === undefined || firstLow === undefined || firstClose === undefined) return null;
      let trend: 1 | -1 = firstClose >= firstOpen ? 1 : -1;
      let sar = trend === 1 ? firstLow : firstHigh;
      let extreme = trend === 1 ? firstHigh : firstLow;
      let acceleration = 0.02;
      for (let i = 1; i < s.closes.length; i += 1) {
        const high = s.highs[i];
        const low = s.lows[i];
        if (high === undefined || low === undefined) return null;
        sar += acceleration * (extreme - sar);
        if (!Number.isFinite(sar)) return null;
        if (trend === 1 && low < sar) {
          trend = -1; sar = high; extreme = low; acceleration = 0.02;
        } else if (trend === -1 && high > sar) {
          trend = 1; sar = low; extreme = high; acceleration = 0.02;
        } else if (trend === 1 && high > extreme) {
          extreme = high; acceleration = Math.min(0.2, acceleration + 0.02);
        } else if (trend === -1 && low < extreme) {
          extreme = low; acceleration = Math.min(0.2, acceleration + 0.02);
        }
      }
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      if (price === undefined || scale === null || !Number.isFinite(sar)) return null;
      const magnitude = bounded(Math.abs(price - sar), scale);
      return magnitude === null ? null : clamp(trend * magnitude, -1, 1);
    },
  },
  {
    id: 'supertrend_signal', name: 'Supertrend', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 30) return null;
      const ranges = trueRanges(s);
      const averages = ranges === null ? null : rollingMean(ranges, 14);
      if (!averages) return null;
      const offset = s.closes.length - averages.length;
      let finalUpper = Number.POSITIVE_INFINITY;
      let finalLower = Number.NEGATIVE_INFINITY;
      let trend: 1 | -1 = 1;
      for (let i = 0; i < averages.length; i += 1) {
        const index = offset + i;
        const high = s.highs[index];
        const low = s.lows[index];
        const close = s.closes[index];
        const previousClose = s.closes[index - 1];
        const atr = averages[i];
        if (high === undefined || low === undefined || close === undefined || previousClose === undefined || atr === undefined) return null;
        const middle = (high + low) / 2;
        const basicUpper = middle + 2 * atr;
        const basicLower = middle - 2 * atr;
        if (!Number.isFinite(basicUpper) || !Number.isFinite(basicLower)) return null;
        finalUpper = basicUpper < finalUpper || previousClose > finalUpper ? basicUpper : finalUpper;
        finalLower = basicLower > finalLower || previousClose < finalLower ? basicLower : finalLower;
        if (trend === 1 && close < finalLower) trend = -1;
        else if (trend === -1 && close > finalUpper) trend = 1;
      }
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      const band = trend === 1 ? finalLower : finalUpper;
      if (price === undefined || scale === null || !Number.isFinite(band)) return null;
      return bounded(price - band, 2 * scale);
    },
  },
  {
    id: 'ichimoku_signal', name: 'Ichimoku Cloud', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 52) return null;
      const high = (period: number): number | null => extremeOf(s.highs, period, true);
      const low = (period: number): number | null => extremeOf(s.lows, period, false);
      const conversionHigh = high(9);
      const conversionLow = low(9);
      const baseHigh = high(26);
      const baseLow = low(26);
      const cloudHigh = high(52);
      const cloudLow = low(52);
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      if (conversionHigh === null || conversionLow === null || baseHigh === null || baseLow === null ||
          cloudHigh === null || cloudLow === null || price === undefined || scale === null) return null;
      const conversion = (conversionHigh + conversionLow) / 2;
      const base = (baseHigh + baseLow) / 2;
      const cloud = (cloudHigh + cloudLow) / 2;
      const momentum = bounded(conversion - base, scale);
      const cloudPosition = bounded(price - cloud, scale);
      if (momentum === null || cloudPosition === null) return null;
      return clamp(0.6 * momentum + 0.4 * cloudPosition, -1, 1);
    },
  },
  {
    id: 'donchian_breakout_signal', name: 'Donchian Channel Breakout', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 1) return null;
      const highest = extremeOf(s.highs, period, true);
      const lowest = extremeOf(s.lows, period, false);
      const price = lastOf(s.closes);
      if (highest === null || lowest === null || price === undefined) return null;
      const middle = (highest + lowest) / 2;
      const halfRange = (highest - lowest) / 2;
      if (!Number.isFinite(middle) || !Number.isFinite(halfRange)) return null;
      return bounded(price - middle, halfRange);
    },
  },
  {
    id: 'keltner_breakout_signal', name: 'Keltner Channel Breakout', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 2) return null;
      const price = lastOf(s.closes);
      const average = lastValue(emaOf(s.closes, period));
      const scale = priceScale(ctx, s);
      if (price === undefined || average === null || scale === null) return null;
      return bounded(price - average, 2 * scale);
    },
  },
  {
    id: 'rsi_wilder_signal', name: 'Relative Strength Index (RSI, Wilder)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 14;
      if (!s || s.closes.length < period + 2) return null;
      const rsi = lastValue(rsiSeries(s.closes, period));
      return rsi === null ? null : clamp((rsi - 50) / 50, -1, 1);
    },
  },
  {
    id: 'stochastic_signal', name: 'Stochastic Oscillator', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 14;
      if (!s || s.closes.length < period) return null;
      const highest = extremeOf(s.highs, period, true);
      const lowest = extremeOf(s.lows, period, false);
      const price = lastOf(s.closes);
      if (highest === null || lowest === null || price === undefined) return null;
      const range = highest - lowest;
      if (!Number.isFinite(range)) return null;
      if (Math.abs(range) < 1e-12) return 0; // pasar datar: netral, bukan nol pembagi.
      return clamp(2 * ((price - lowest) / range) - 1, -1, 1);
    },
  },
  {
    id: 'stoch_rsi_signal', name: 'Stochastic RSI', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 14;
      if (!s || s.closes.length < period * 2 + 2) return null;
      const rsi = rsiSeries(s.closes, period);
      if (!rsi || rsi.length < period) return null;
      const highest = extremeOf(rsi, period, true);
      const lowest = extremeOf(rsi, period, false);
      const current = lastOf(rsi);
      if (highest === null || lowest === null || current === undefined) return null;
      const range = highest - lowest;
      if (!Number.isFinite(range)) return null;
      if (Math.abs(range) < 1e-12) return 0;
      return clamp(2 * ((current - lowest) / range) - 1, -1, 1);
    },
  },
  {
    id: 'cci_signal', name: 'Commodity Channel Index (CCI)', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.typical.length < period) return null;
      const window = s.typical.slice(-period);
      const average = meanOf(window);
      if (!Number.isFinite(average)) return null;
      let deviation = 0;
      for (const value of window) deviation += Math.abs(value - average);
      const meanDeviation = deviation / period;
      const current = lastOf(s.typical);
      if (current === undefined || !Number.isFinite(meanDeviation)) return null;
      const cci = guardedDivide(current - average, 0.015 * meanDeviation);
      return cci === null ? null : clamp(cci / 100, -1, 1);
    },
  },
  {
    id: 'williams_r_signal', name: 'Williams %R', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 14;
      if (!s || s.closes.length < period) return null;
      const highest = extremeOf(s.highs, period, true);
      const lowest = extremeOf(s.lows, period, false);
      const price = lastOf(s.closes);
      if (highest === null || lowest === null || price === undefined) return null;
      const range = highest - lowest;
      if (!Number.isFinite(range)) return null;
      if (Math.abs(range) < 1e-12) return 0;
      return clamp(2 * ((price - lowest) / range) - 1, -1, 1);
    },
  },
  {
    id: 'roc_signal', name: 'Rate of Change (ROC)', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 12;
      if (!s || s.closes.length < period + 1) return null;
      const roc = lastValue(rocSeries(s.closes, period));
      return roc === null ? null : clamp(roc / 5, -1, 1);
    },
  },
  {
    id: 'trix_signal', name: 'TRIX', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 15;
      if (!s || s.closes.length < period * 3 + 3) return null;
      const first = emaOf(s.closes, period);
      const second = emaOf(first ?? [], period);
      const third = emaOf(second ?? [], period);
      if (!third || third.length < 2) return null;
      const current = lastValue(third);
      const previous = third[third.length - 2];
      if (current === null || previous === undefined || !(previous > 0)) return null;
      return bounded(current - previous, previous * 0.005);
    },
  },
  {
    id: 'awesome_oscillator_signal', name: 'Awesome Oscillator', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.midpoint.length < 34) return null;
      const fast = smaOf(s.midpoint, 5);
      const slow = smaOf(s.midpoint, 34);
      const scale = priceScale(ctx, s);
      if (fast === null || slow === null || scale === null) return null;
      return bounded(fast - slow, scale);
    },
  },
  {
    id: 'vortex_signal', name: 'Vortex Indicator', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const period = 14;
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < period + 2) return null;
      const ranges = trueRanges(s);
      const plusMoves: number[] = [];
      const minusMoves: number[] = [];
      for (let i = 1; i < s.closes.length; i += 1) {
        const high = s.highs[i];
        const low = s.lows[i];
        const previousHigh = s.highs[i - 1];
        const previousLow = s.lows[i - 1];
        if (high === undefined || low === undefined || previousHigh === undefined || previousLow === undefined) return null;
        plusMoves.push(Math.abs(high - previousLow));
        minusMoves.push(Math.abs(low - previousHigh));
      }
      if (!ranges) return null;
      const plusSums = wilderSum(plusMoves, period);
      const minusSums = wilderSum(minusMoves, period);
      const rangeSums = wilderSum(ranges, period);
      if (!plusSums || !minusSums || !rangeSums) return null;
      const plusVi = guardedDivide(lastValue(plusSums) ?? 0, lastValue(rangeSums) ?? 0);
      const minusVi = guardedDivide(lastValue(minusSums) ?? 0, lastValue(rangeSums) ?? 0);
      if (plusVi === null || minusVi === null) return null;
      return clamp(plusVi - minusVi, -1, 1);
    },
  },
  {
    id: 'coppock_signal', name: 'Coppock Curve', role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 25) return null;
      const fast = rocSeries(s.closes, 11);
      const slow = rocSeries(s.closes, 14);
      if (!fast || !slow || slow.length < 10) return null;
      const offset = fast.length - slow.length;
      const combined: number[] = [];
      for (let i = 0; i < slow.length; i += 1) {
        const f = fast[offset + i];
        const l = slow[i];
        if (f === undefined || l === undefined) return null;
        combined.push(f + l);
      }
      const curve = wmaOf(combined, 10);
      return curve === null ? null : clamp(curve / 5, -1, 1);
    },
  },
  {
    id: 'kst_signal', name: 'Know Sure Thing (KST)', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 41) return null;
      const periods = [10, 15, 20, 30];
      const weights = [1, 2, 3, 4];
      const series = periods.map((period) => rocSeries(s.closes, period));
      if (series.some((item) => item === null)) return null;
      const aligned = series as readonly (readonly number[])[];
      const size = Math.min(...aligned.map((item) => item.length));
      if (size < 9) return null;
      const combined: number[] = [];
      for (let i = 0; i < size; i += 1) {
        let value = 0;
        for (let k = 0; k < aligned.length; k += 1) {
          const row = aligned[k];
          const weight = weights[k];
          if (row === undefined || weight === undefined) return null;
          const point = row[row.length - size + i];
          if (point === undefined) return null;
          value += point * weight;
        }
        combined.push(value);
      }
      const kst = lastValue(emaOf(combined, 9));
      return kst === null ? null : clamp(kst / 10, -1, 1);
    },
  },
  {
    id: 'linear_regression_slope_signal', name: 'Linear Regression Slope', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 30;
      if (!s || s.closes.length < period) return null;
      const closes = s.closes.slice(-period);
      if (!isFiniteSeries(closes)) return null;
      const regression = linearRegressionOf(closes.map((_, index) => index), closes);
      const price = lastOf(closes);
      if (!regression || price === undefined || !(price > 0)) return null;
      return bounded(regression.slope, price * 0.001);
    },
  },
  {
    id: 'kalman_filter_trend_signal', name: 'Kalman Filter Trend', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < ctx.config.minSamples) return null;
      const processNoise = 1e-4;
      const measurementNoise = 1e-2;
      const first = s.closes[0];
      if (first === undefined) return null;
      let estimate = first;
      let error = 1;
      for (const price of s.closes.slice(1)) {
        const predictedError = error + processNoise;
        const gain = guardedDivide(predictedError, predictedError + measurementNoise);
        if (gain === null) return null;
        estimate += gain * (price - estimate);
        error = (1 - gain) * predictedError;
        if (!Number.isFinite(estimate) || !Number.isFinite(error)) return null;
      }
      const price = lastOf(s.closes);
      const scale = priceScale(ctx, s);
      if (price === undefined || scale === null) return null;
      return bounded(price - estimate, scale);
    },
  },
  {
    id: 'tsmom_signal', name: 'Time-Series Momentum (TSMOM)', role: 'RET', weight: 1.1,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const lookback = 20;
      if (!s || s.closes.length < lookback + 1) return null;
      const returns = logReturnsOf(s.closes).slice(-lookback);
      if (returns.length < lookback || !isFiniteSeries(returns)) return null;
      const momentum = returns.reduce((total, value) => total + value, 0);
      const scale = sampleStdDevOf(returns) * Math.sqrt(lookback);
      return bounded(momentum, scale);
    },
  },
  {
    id: 'cross_sectional_momentum_signal', name: 'Cross-Sectional Momentum', role: 'RET', weight: 1.1,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const lookback = 20;
      if (!s || s.closes.length < lookback + 1) return null;
      const current = lastOf(s.closes);
      const previous = s.closes[s.closes.length - lookback - 1];
      if (current === undefined || previous === undefined || !(previous > 0)) return null;
      const ratio = guardedDivide(current, previous);
      if (ratio === null) return null;
      const ownReturn = ratio - 1;
      const peerReturns: number[] = [];
      for (const [symbol, candles] of Object.entries(ctx.peerCandles)) {
        if (symbol === ctx.symbol) continue;
        const closes = candles
          .filter((candle) => Number.isFinite(candle.close) && candle.close > 0)
          .map((candle) => candle.close);
        if (closes.length < lookback + 1) continue;
        const peerCurrent = closes[closes.length - 1];
        const peerPrevious = closes[closes.length - lookback - 1];
        if (peerCurrent === undefined || peerPrevious === undefined || !(peerPrevious > 0)) continue;
        const peerRatio = guardedDivide(peerCurrent, peerPrevious);
        if (peerRatio !== null) peerReturns.push(peerRatio - 1);
      }
      if (!isFiniteSeries(peerReturns) || !Number.isFinite(ownReturn)) return null;
      // Fallback aman: feeder multi-aset belum lengkap -> pakai momentum aset sendiri.
      if (peerReturns.length === 0) return clamp(ownReturn / 0.05, -1, 1);
      const peerMean = meanOf(peerReturns);
      const dispersion = sampleStdDevOf(peerReturns);
      const scale = dispersion > 1e-6 ? dispersion : 0.05;
      return clamp((ownReturn - peerMean) / scale, -1, 1);
    },
  },
  {
    id: 'heikin_ashi_trend_signal', name: 'Heikin-Ashi Trend', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < ctx.config.minSamples) return null;
      const firstOpen = s.opens[0];
      const firstClose = s.closes[0];
      if (firstOpen === undefined || firstClose === undefined) return null;
      let haOpen = firstOpen;
      let haClose = firstClose;
      for (let i = 1; i < s.closes.length; i += 1) {
        const open = s.opens[i];
        const high = s.highs[i];
        const low = s.lows[i];
        const close = s.closes[i];
        if (open === undefined || high === undefined || low === undefined || close === undefined) return null;
        haOpen = (haOpen + haClose) / 2;
        haClose = (open + high + low + close) / 4;
        if (!Number.isFinite(haOpen) || !Number.isFinite(haClose)) return null;
      }
      const scale = priceScale(ctx, s);
      if (scale === null) return null;
      return bounded(haClose - haOpen, scale);
    },
  },
];



/* Batch 2 — estimators/reversion factors derivable from the existing OHLCV/RET contract. */
interface Batch2Formula {
  readonly id: string;
  readonly name: string;
  readonly role: FormulaRole;
  readonly weight: number;
  readonly evaluate: (context: FormulaContext) => number | null;
  readonly source?: FormulaSource | undefined;
  readonly isSimulated?: boolean | undefined;
}

function rollingStd(values: readonly number[], period: number): number[] | null {
  if (period < 2 || values.length < period) return null;
  const result: number[] = [];
  for (let end = period; end <= values.length; end += 1) {
    const window = values.slice(end - period, end);
    if (!isFiniteSeries(window)) return null;
    result.push(sampleStdDevOf(window));
  }
  return result;
}


const BATCH2_FORMULAS: readonly Batch2Formula[] = [
  {
    id: 'rolling_zscore_reversion_signal', name: 'Rolling Z-Score Reversion', role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const window = s.closes.slice(-period);
      const deviation = sampleStdDevOf(window);
      const price = lastOf(s.closes);
      if (price === undefined || !(deviation > 0)) return null;
      return clamp(-(price - meanOf(window)) / (3 * deviation), -1, 1);
    },
  },
  {
    id: 'bollinger_bands_signal', name: 'Bollinger Bands', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const window = s.closes.slice(-period);
      const deviation = sampleStdDevOf(window);
      const price = lastOf(s.closes);
      if (price === undefined || !(deviation > 0)) return null;
      return clamp((price - meanOf(window)) / (2 * deviation), -1, 1);
    },
  },
  {
    id: 'bollinger_percent_b_signal', name: 'Bollinger %B', role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const window = s.closes.slice(-period);
      const deviation = sampleStdDevOf(window);
      const price = lastOf(s.closes);
      if (price === undefined || !(deviation > 0)) return null;
      const percentB = (price - (meanOf(window) - 2 * deviation)) / (4 * deviation);
      return Number.isFinite(percentB) ? clamp(2 * percentB - 1, -1, 1) : null;
    },
  },
  {
    id: 'connors_rsi_signal', name: 'Connors RSI', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 105) return null;
      const priceRsi = lastValue(rsiSeries(s.closes, 3));
      const streaks: number[] = [];
      let streak = 0;
      for (let i = 1; i < s.closes.length; i += 1) {
        const current = s.closes[i];
        const previous = s.closes[i - 1];
        if (current === undefined || previous === undefined) return null;
        streak = current > previous ? Math.max(0, streak) + 1
          : current < previous ? Math.min(0, streak) - 1 : 0;
        streaks.push(streak);
      }
      const streakRsi = lastValue(rsiSeries(streaks, 2));
      const returns = s.closes.slice(1).map((value, index) => {
        const previous = s.closes[index];
        return previous !== undefined && previous > 0 ? (value / previous - 1) * 100 : Number.NaN;
      });
      const currentReturn = lastOf(returns);
      const history = returns.slice(-100, -1);
      if (priceRsi === null || streakRsi === null || currentReturn === undefined ||
          history.length < 50 || !isFiniteSeries(history)) return null;
      const rank = history.filter((value) => value <= currentReturn).length / history.length;
      const combined = (priceRsi + streakRsi + rank * 100) / 3;
      return clamp((50 - combined) / 50, -1, 1);
    },
  },
  {
    id: 'percentile_rank_reversion_signal', name: 'Percentile Rank Reversion', role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 100;
      if (!s || s.closes.length < period) return null;
      const window = s.closes.slice(-period);
      const current = lastOf(window);
      if (current === undefined) return null;
      const rank = window.filter((value) => value <= current).length / window.length;
      return clamp(1 - 2 * rank, -1, 1);
    },
  },
  {
    id: 'parkinson_volatility_risk_filter', name: 'Parkinson Volatility', role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const values: number[] = [];
      for (let i = s.closes.length - period; i < s.closes.length; i += 1) {
        const high = s.highs[i], low = s.lows[i];
        if (high === undefined || low === undefined || high <= 0 || low <= 0 || high < low) return null;
        values.push(Math.log(high / low) ** 2);
      }
      const variance = meanOf(values) / (4 * Math.log(2));
      return Number.isFinite(variance) && variance >= 0
        ? clamp(1 / (1 + Math.sqrt(variance) * 100), 0, 1) : null;
    },
  },
  {
    id: 'garman_klass_volatility_risk_filter', name: 'Garman-Klass Volatility', role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const values: number[] = [];
      for (let i = s.closes.length - period; i < s.closes.length; i += 1) {
        const open = s.opens[i], high = s.highs[i], low = s.lows[i], close = s.closes[i];
        if (open === undefined || high === undefined || low === undefined || close === undefined ||
            Math.min(open, high, low, close) <= 0 || high < low) return null;
        const hl = Math.log(high / low), co = Math.log(close / open);
        values.push(0.5 * hl * hl - (2 * Math.log(2) - 1) * co * co);
      }
      const variance = Math.max(0, meanOf(values));
      return clamp(1 / (1 + Math.sqrt(variance) * 100), 0, 1);
    },
  },
  {
    id: 'rogers_satchell_volatility_risk_filter', name: 'Rogers-Satchell Volatility', role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const values: number[] = [];
      for (let i = s.closes.length - period; i < s.closes.length; i += 1) {
        const open = s.opens[i], high = s.highs[i], low = s.lows[i], close = s.closes[i];
        if (open === undefined || high === undefined || low === undefined || close === undefined ||
            Math.min(open, high, low, close) <= 0 || high < low) return null;
        values.push(Math.log(high / close) * Math.log(high / open) +
          Math.log(low / close) * Math.log(low / open));
      }
      const variance = Math.max(0, meanOf(values));
      return clamp(1 / (1 + Math.sqrt(variance) * 100), 0, 1);
    },
  },
  {
    id: 'yang_zhang_volatility_risk_filter', name: 'Yang-Zhang Volatility', role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period + 1) return null;
      const overnight: number[] = [], openClose: number[] = [], rs: number[] = [];
      for (let i = s.closes.length - period; i < s.closes.length; i += 1) {
        const open = s.opens[i], high = s.highs[i], low = s.lows[i], close = s.closes[i], previous = s.closes[i - 1];
        if (open === undefined || high === undefined || low === undefined || close === undefined ||
            previous === undefined || Math.min(open, high, low, close, previous) <= 0 || high < low) return null;
        overnight.push(Math.log(open / previous));
        openClose.push(Math.log(close / open));
        rs.push(Math.log(high / close) * Math.log(high / open) +
          Math.log(low / close) * Math.log(low / open));
      }
      const k = 0.34 / (1.34 + (period + 1) / (period - 1));
      const variance = sampleStdDevOf(overnight) ** 2 +
        k * sampleStdDevOf(openClose) ** 2 + (1 - k) * Math.max(0, meanOf(rs));
      return Number.isFinite(variance) && variance >= 0
        ? clamp(1 / (1 + Math.sqrt(variance) * 100), 0, 1) : null;
    },
  },
  {
    id: 'ewma_volatility_risk_filter', name: 'EWMA Volatility (RiskMetrics)', role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 21) return null;
      const returns = logReturnsOf(s.closes);
      if (returns.length < 20 || !isFiniteSeries(returns)) return null;
      const lambda = 0.94;
      let variance = (returns[0] ?? 0) ** 2;
      for (const value of returns.slice(1)) variance = lambda * variance + (1 - lambda) * value ** 2;
      return Number.isFinite(variance) && variance >= 0
        ? clamp(1 / (1 + Math.sqrt(variance) * 100), 0, 1) : null;
    },
  },
  {
    id: 'historical_vol_percentile_risk_filter', name: 'Historical Volatility Percentile Rank', role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const returns = s ? logReturnsOf(s.closes) : [];
      const volatility = rollingStd(returns, 20);
      if (!volatility || volatility.length < 20) return null;
      const current = lastOf(volatility);
      const history = volatility.slice(-20, -1);
      if (current === undefined || history.length < 10) return null;
      const rank = history.filter((value) => value <= current).length / history.length;
      return clamp(1 - rank, 0, 1);
    },
  },
  {
    id: 'vol_regime_ratio_risk_filter', name: 'Volatility Regime Ratio (Short/Long)', role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const returns = s ? logReturnsOf(s.closes) : [];
      const short = lastValue(rollingStd(returns, 10));
      const long = lastValue(rollingStd(returns, 40));
      if (short === null || long === null || !(long > 0)) return null;
      const ratio = short / long;
      return Number.isFinite(ratio) ? clamp(1 / Math.max(1, ratio), 0, 1) : null;
    },
  },
  {
    id: 'bollinger_bandwidth_risk_filter', name: 'Bollinger Bandwidth', role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 20;
      if (!s || s.closes.length < period) return null;
      const window = s.closes.slice(-period);
      const middle = meanOf(window);
      const deviation = sampleStdDevOf(window);
      if (!(middle > 0) || !Number.isFinite(deviation)) return null;
      const bandwidth = 4 * deviation / middle;
      return clamp(1 / (1 + bandwidth * 100), 0, 1);
    },
  },
  {
    id: 'atr_natr_risk_filter', name: 'ATR / Normalized ATR (NATR)', role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      if (!s || s.closes.length < 15) return null;
      const ranges = trueRanges(s);
      const atr = ranges ? meanOf(ranges.slice(-14)) : Number.NaN;
      const close = lastOf(s.closes);
      if (close === undefined || !(close > 0) || !Number.isFinite(atr)) return null;
      const natr = atr / close;
      return clamp(1 / (1 + natr * 100), 0, 1);
    },
  },
  {
    id: 'chaikin_volatility_risk_filter', name: 'Chaikin Volatility', role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const s = ohlcvSeries(ctx);
      const period = 10;
      if (!s || s.closes.length < period * 2 + 1) return null;
      const ranges = s.highs.map((high, index) => {
        const low = s.lows[index];
        return low === undefined ? Number.NaN : high - low;
      });
      const current = lastValue(emaOf(ranges, period));
      const previousWindow = ranges.slice(0, -period);
      const previous = lastValue(emaOf(previousWindow, period));
      if (current === null || previous === null || !(previous > 0)) return null;
      const changePct = (current / previous - 1) * 100;
      return Number.isFinite(changePct) ? clamp(1 / (1 + Math.abs(changePct) / 100), 0, 1) : null;
    },
  },
];

export const BATCH2_FORMULA_IDS: readonly string[] = BATCH2_FORMULAS.map((formula) => formula.id);

export function registerBatch2Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH2_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: formula.role === 'RISK_FILTER' ? 'simulation_greeks_risk' : 'mean_reversion_statarb',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}


/** ID batch 1 diekspos agar UI/tests dapat menghitung kapasitas secara dinamis. */
export const BATCH1_FORMULA_IDS: readonly string[] = BATCH1_FORMULAS.map((formula) => formula.id);

/**
 * Mendaftarkan tepat 33 rumus batch 1. Bisa dipanggil ulang pada engine kosong
 * (`new QuantFormulaEngine({}, false)`) tanpa menyentuh registry default.
 */
export function registerBatch1Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH1_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: formula.role === 'RISK_FILTER' ? 'simulation_greeks_risk' : 'return_momentum_volatility',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}


/* Batch 3 — RET-only statistical diagnostics with explicit non-p-value semantics. */
const BATCH3_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'hurst_rs_risk_filter', name: 'Hurst Exponent (R/S)', role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      if (returns.length < 256 || !isFiniteSeries(returns)) return null;
      const sizes = [8, 16, 32, 64] as const;
      const logSizes: number[] = [];
      const logRs: number[] = [];
      for (const size of sizes) {
        const ratios: number[] = [];
        for (let start = 0; start + size <= returns.length; start += size) {
          const segment = returns.slice(start, start + size);
          const deviation = sampleStdDevOf(segment);
          if (!(deviation > 0)) continue;
          const average = meanOf(segment);
          let cumulative = 0, minimum = 0, maximum = 0;
          for (const value of segment) {
            cumulative += value - average;
            minimum = Math.min(minimum, cumulative);
            maximum = Math.max(maximum, cumulative);
          }
          const ratio = (maximum - minimum) / deviation;
          if (Number.isFinite(ratio) && ratio > 0) ratios.push(ratio);
        }
        if (ratios.length < 3) continue;
        const rs = meanOf(ratios);
        if (!(rs > 0)) continue;
        logSizes.push(Math.log(size));
        logRs.push(Math.log(rs));
      }
      if (logSizes.length < 3) return null;
      const regression = linearRegressionOf(logSizes, logRs);
      if (!regression || !Number.isFinite(regression.slope)) return null;
      const hurst = clamp(regression.slope, 0, 1);
      // 1.0 means near-random-walk; extremes are regime warnings, not direction.
      return clamp(1 - 2 * Math.abs(hurst - 0.5), 0, 1);
    },
  },
  {
    id: 'lo_mackinlay_variance_ratio_risk_filter', name: 'Lo-MacKinlay Variance Ratio',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      const q = 5;
      if (returns.length < 60 || !isFiniteSeries(returns)) return null;
      const oneStepVariance = sampleStdDevOf(returns) ** 2;
      if (!(oneStepVariance > 0)) return null;
      const aggregated: number[] = [];
      for (let end = q; end <= returns.length; end += 1) {
        aggregated.push(returns.slice(end - q, end).reduce((sum, value) => sum + value, 0));
      }
      if (aggregated.length < 20) return null;
      const qVariance = sampleStdDevOf(aggregated) ** 2;
      const varianceRatio = qVariance / (q * oneStepVariance);
      if (!Number.isFinite(varianceRatio) || !(varianceRatio > 0)) return null;
      // Descriptive variance-ratio score only; no Lo-MacKinlay Z statistic or p-value.
      return clamp(1 / (1 + Math.abs(Math.log(varianceRatio))), 0, 1);
    },
  },
  {
    id: 'vol_of_vol_risk_filter', name: 'Vol-of-Vol', role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      const period = 20;
      if (returns.length < period * 2 || !isFiniteSeries(returns)) return null;
      const rollingVolatility: number[] = [];
      for (let end = period; end <= returns.length; end += 1) {
        rollingVolatility.push(sampleStdDevOf(returns.slice(end - period, end)));
      }
      if (rollingVolatility.length < period || !isFiniteSeries(rollingVolatility)) return null;
      const volOfVol = sampleStdDevOf(rollingVolatility);
      return Number.isFinite(volOfVol) && volOfVol >= 0
        ? clamp(1 / (1 + volOfVol * 1000), 0, 1) : null;
    },
  },
];

export const BATCH3_FORMULA_IDS: readonly string[] = BATCH3_FORMULAS.map((formula) => formula.id);

export function registerBatch3Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH3_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 4 — empirical volatility regime and cross-asset diagnostics. */
const BATCH4_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'dfa_exponent_risk_filter', name: 'Detrended Fluctuation Analysis (DFA)',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      if (returns.length < 256 || !isFiniteSeries(returns)) return null;
      const sizes = [8, 16, 32, 64] as const;
      const logSizes: number[] = [];
      const logFluctuations: number[] = [];
      for (const size of sizes) {
        const fluctuations: number[] = [];
        for (let start = 0; start + size <= returns.length; start += size) {
          const segment = returns.slice(start, start + size);
          const average = meanOf(segment);
          const profile: number[] = [];
          let cumulative = 0;
          for (const value of segment) {
            cumulative += value - average;
            profile.push(cumulative);
          }
          const trend = linearRegressionOf(profile.map((_, index) => index), profile);
          if (!trend) continue;
          let squaredError = 0;
          for (let i = 0; i < profile.length; i += 1) {
            const actual = profile[i];
            if (actual === undefined) continue;
            const residual = actual - (trend.intercept + trend.slope * i);
            squaredError += residual * residual;
          }
          const fluctuation = Math.sqrt(squaredError / size);
          if (Number.isFinite(fluctuation) && fluctuation > 0) fluctuations.push(fluctuation);
        }
        if (fluctuations.length < 3) continue;
        const value = meanOf(fluctuations);
        if (!(value > 0)) continue;
        logSizes.push(Math.log(size));
        logFluctuations.push(Math.log(value));
      }
      if (logSizes.length < 3) return null;
      const regression = linearRegressionOf(logSizes, logFluctuations);
      if (!regression || !Number.isFinite(regression.slope)) return null;
      const exponent = clamp(regression.slope, 0, 1);
      return clamp(1 - 2 * Math.abs(exponent - 0.5), 0, 1);
    },
  },
  {
    id: 'volatility_cone_risk_filter', name: 'Volatility Cone',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      const horizons = [10, 20, 40, 80] as const;
      if (returns.length < 100 || !isFiniteSeries(returns)) return null;
      const ranks: number[] = [];
      for (const horizon of horizons) {
        const series = rollingStd(returns, horizon);
        if (!series || series.length < 3) return null;
        const current = lastOf(series);
        const history = series.slice(0, -1);
        if (current === undefined || history.length < 2 || !isFiniteSeries(history)) return null;
        ranks.push(history.filter((value) => value <= current).length / history.length);
      }
      const percentile = meanOf(ranks);
      return Number.isFinite(percentile) ? clamp(1 - percentile, 0, 1) : null;
    },
  },
  {
    id: 'rolling_correlation_risk_filter', name: 'Rolling Correlation',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const asset = ctx.features.assetAlignedReturns;
      const benchmark = ctx.features.benchmarkReturns;
      const size = Math.min(asset.length, benchmark.length);
      const window = 60;
      if (size < window) return null;
      const assetWindow = asset.slice(size - window, size);
      const benchmarkWindow = benchmark.slice(size - window, size);
      if (!isFiniteSeries(assetWindow) || !isFiniteSeries(benchmarkWindow)) return null;
      const regression = linearRegressionOf(benchmarkWindow, assetWindow);
      if (!regression || !Number.isFinite(regression.correlation)) return null;
      // Higher score means lower absolute benchmark co-movement; not a hedge ratio.
      return clamp(1 - Math.abs(regression.correlation), 0, 1);
    },
  },
];

export const BATCH4_FORMULA_IDS: readonly string[] = BATCH4_FORMULAS.map((formula) => formula.id);

export function registerBatch4Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH4_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 5 — constrained, deterministic Gaussian QMLE for GARCH(1,1). */
const BATCH5_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'garch_11_qmle_risk_filter', name: 'GARCH(1,1)',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      if (returns.length < 100 || !isFiniteSeries(returns)) return null;
      const mean = meanOf(returns);
      const centered = returns.map((value) => value - mean);
      const unconditionalVariance = sampleStdDevOf(centered) ** 2;
      if (!(unconditionalVariance > 1e-12) || !Number.isFinite(unconditionalVariance)) return null;
      let bestLikelihood = Number.POSITIVE_INFINITY;
      let bestVariance: number | null = null;
      // Deterministic profile grid; omega is set to preserve sample unconditional variance.
      for (let alphaStep = 1; alphaStep <= 10; alphaStep += 1) {
        const alpha = alphaStep * 0.02;
        for (let betaStep = 0; betaStep <= 9; betaStep += 1) {
          const beta = 0.70 + betaStep * 0.03;
          if (alpha + beta >= 0.995) continue;
          const omega = unconditionalVariance * (1 - alpha - beta);
          let variance = unconditionalVariance;
          let likelihood = 0;
          let valid = true;
          for (let i = 1; i < centered.length; i += 1) {
            const previous = centered[i - 1];
            const current = centered[i];
            if (previous === undefined || current === undefined) {
              valid = false;
              break;
            }
            variance = omega + alpha * previous * previous + beta * variance;
            if (!(variance > 1e-14) || !Number.isFinite(variance)) {
              valid = false;
              break;
            }
            likelihood += Math.log(variance) + (current * current) / variance;
          }
          if (valid && Number.isFinite(likelihood) && likelihood < bestLikelihood) {
            bestLikelihood = likelihood;
            bestVariance = variance;
          }
        }
      }
      if (bestVariance === null) return null;
      const annualisedVolatility = Math.sqrt(bestVariance * ctx.features.periodsPerYear);
      return Number.isFinite(annualisedVolatility)
        ? clamp(1 / (1 + annualisedVolatility), 0, 1) : null;
    },
  },
];

export const BATCH5_FORMULA_IDS: readonly string[] = BATCH5_FORMULAS.map((formula) => formula.id);

export function registerBatch5Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH5_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 6 — deterministic profile-QMLE asymmetric GARCH variants. */
const BATCH6_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'egarch_11_risk_filter', name: 'EGARCH(1,1)',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      if (returns.length < 100 || !isFiniteSeries(returns)) return null;
      const mean = meanOf(returns);
      const residuals = returns.map((value) => value - mean);
      const unconditionalVariance = sampleStdDevOf(residuals) ** 2;
      if (!(unconditionalVariance > 1e-12) || !Number.isFinite(unconditionalVariance)) return null;
      const expectedAbsNormal = Math.sqrt(2 / Math.PI);
      let bestLikelihood = Number.POSITIVE_INFINITY;
      let bestVariance: number | null = null;
      for (let alphaStep = 1; alphaStep <= 5; alphaStep += 1) {
        const alpha = alphaStep * 0.05;
        for (let betaStep = 0; betaStep <= 5; betaStep += 1) {
          const beta = 0.70 + betaStep * 0.05;
          const omega = (1 - beta) * Math.log(unconditionalVariance);
          for (let gammaStep = -2; gammaStep <= 2; gammaStep += 1) {
            const gamma = gammaStep * 0.1;
            let logVariance = Math.log(unconditionalVariance);
            let likelihood = 0;
            let valid = true;
            for (let i = 1; i < residuals.length; i += 1) {
              const previous = residuals[i - 1];
              const current = residuals[i];
              if (previous === undefined || current === undefined) {
                valid = false;
                break;
              }
              const z = previous / Math.sqrt(Math.exp(logVariance));
              logVariance = omega + beta * logVariance +
                alpha * (Math.abs(z) - expectedAbsNormal) + gamma * z;
              if (!Number.isFinite(logVariance) || logVariance < -40 || logVariance > 40) {
                valid = false;
                break;
              }
              const variance = Math.exp(logVariance);
              likelihood += logVariance + (current * current) / variance;
            }
            if (valid && Number.isFinite(likelihood) && likelihood < bestLikelihood) {
              bestLikelihood = likelihood;
              bestVariance = Math.exp(logVariance);
            }
          }
        }
      }
      if (bestVariance === null) return null;
      const annualisedVolatility = Math.sqrt(bestVariance * ctx.features.periodsPerYear);
      return Number.isFinite(annualisedVolatility)
        ? clamp(1 / (1 + annualisedVolatility), 0, 1) : null;
    },
  },
  {
    id: 'gjr_garch_11_risk_filter', name: 'GJR-GARCH(1,1)',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const returns = logReturnsOf(ctx.candles.map((candle) => candle.close));
      if (returns.length < 100 || !isFiniteSeries(returns)) return null;
      const mean = meanOf(returns);
      const residuals = returns.map((value) => value - mean);
      const unconditionalVariance = sampleStdDevOf(residuals) ** 2;
      if (!(unconditionalVariance > 1e-12) || !Number.isFinite(unconditionalVariance)) return null;
      let bestLikelihood = Number.POSITIVE_INFINITY;
      let bestVariance: number | null = null;
      for (let alphaStep = 1; alphaStep <= 5; alphaStep += 1) {
        const alpha = alphaStep * 0.04;
        for (let betaStep = 0; betaStep <= 5; betaStep += 1) {
          const beta = 0.70 + betaStep * 0.05;
          for (let gammaStep = 1; gammaStep <= 5; gammaStep += 1) {
            const gamma = gammaStep * 0.04;
            if (alpha + beta + gamma / 2 >= 0.995) continue;
            const omega = unconditionalVariance * (1 - alpha - beta - gamma / 2);
            let variance = unconditionalVariance;
            let likelihood = 0;
            let valid = true;
            for (let i = 1; i < residuals.length; i += 1) {
              const previous = residuals[i - 1];
              const current = residuals[i];
              if (previous === undefined || current === undefined) {
                valid = false;
                break;
              }
              const leverage = previous < 0 ? gamma : 0;
              variance = omega + (alpha + leverage) * previous * previous + beta * variance;
              if (!(variance > 1e-14) || !Number.isFinite(variance)) {
                valid = false;
                break;
              }
              likelihood += Math.log(variance) + (current * current) / variance;
            }
            if (valid && Number.isFinite(likelihood) && likelihood < bestLikelihood) {
              bestLikelihood = likelihood;
              bestVariance = variance;
            }
          }
        }
      }
      if (bestVariance === null) return null;
      const annualisedVolatility = Math.sqrt(bestVariance * ctx.features.periodsPerYear);
      return Number.isFinite(annualisedVolatility)
        ? clamp(1 / (1 + annualisedVolatility), 0, 1) : null;
    },
  },
];

export const BATCH6_FORMULA_IDS: readonly string[] = BATCH6_FORMULAS.map((formula) => formula.id);

export function registerBatch6Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH6_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 7 — rank-based cross-asset dependence diagnostics. */
function averageRanks(values: readonly number[]): number[] | null {
  if (!isFiniteSeries(values) || values.length === 0) return null;
  const ordered = values.map((value, index) => ({ value, index }))
    .sort((left, right) => left.value - right.value);
  const ranks = new Array<number>(values.length);
  let start = 0;
  while (start < ordered.length) {
    let end = start + 1;
    while (end < ordered.length && ordered[end]?.value === ordered[start]?.value) end += 1;
    const averageRank = ((start + 1) + end) / 2;
    for (let i = start; i < end; i += 1) {
      const entry = ordered[i];
      if (entry) ranks[entry.index] = averageRank;
    }
    start = end;
  }
  return isFiniteSeries(ranks) ? ranks : null;
}

const BATCH7_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'spearman_rank_correlation_risk_filter', name: 'Spearman Rank Correlation',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const asset = ctx.features.assetAlignedReturns;
      const benchmark = ctx.features.benchmarkReturns;
      const size = Math.min(asset.length, benchmark.length);
      const window = 60;
      if (size < window) return null;
      const assetWindow = asset.slice(size - window, size);
      const benchmarkWindow = benchmark.slice(size - window, size);
      const assetRanks = averageRanks(assetWindow);
      const benchmarkRanks = averageRanks(benchmarkWindow);
      if (!assetRanks || !benchmarkRanks) return null;
      const regression = linearRegressionOf(benchmarkRanks, assetRanks);
      if (!regression || !Number.isFinite(regression.correlation)) return null;
      return clamp(1 - Math.abs(regression.correlation), 0, 1);
    },
  },
  {
    id: 'kendall_tau_correlation_risk_filter', name: 'Kendall Tau-b',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const asset = ctx.features.assetAlignedReturns;
      const benchmark = ctx.features.benchmarkReturns;
      const size = Math.min(asset.length, benchmark.length);
      const window = 60;
      if (size < window) return null;
      const x = asset.slice(size - window, size);
      const y = benchmark.slice(size - window, size);
      if (!isFiniteSeries(x) || !isFiniteSeries(y)) return null;
      let concordant = 0, discordant = 0, tiesX = 0, tiesY = 0;
      for (let i = 0; i < window - 1; i += 1) {
        const xi = x[i], yi = y[i];
        if (xi === undefined || yi === undefined) return null;
        for (let j = i + 1; j < window; j += 1) {
          const xj = x[j], yj = y[j];
          if (xj === undefined || yj === undefined) return null;
          const dx = Math.sign(xi - xj);
          const dy = Math.sign(yi - yj);
          if (dx === 0 && dy === 0) continue;
          if (dx === 0) tiesX += 1;
          else if (dy === 0) tiesY += 1;
          else if (dx === dy) concordant += 1;
          else discordant += 1;
        }
      }
      const denominator = Math.sqrt(
        (concordant + discordant + tiesX) * (concordant + discordant + tiesY),
      );
      if (!(denominator > 0)) return null;
      const tau = (concordant - discordant) / denominator;
      return Number.isFinite(tau) ? clamp(1 - Math.abs(tau), 0, 1) : null;
    },
  },
];

export const BATCH7_FORMULA_IDS: readonly string[] = BATCH7_FORMULAS.map((formula) => formula.id);

export function registerBatch7Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH7_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 8 — volume/liquidity factors supported by validated OHLCV candles. */
function moneyFlowMultiplier(high: number, low: number, close: number): number | null {
  if (!isFiniteSeries([high, low, close]) || high < low || close < low || close > high) return null;
  const range = high - low;
  return range > 0 ? clamp(((close - low) - (high - close)) / range, -1, 1) : 0;
}

function accumulationDistribution(values: OhlcvSeries): number[] | null {
  const result: number[] = [];
  let running = 0;
  for (let i = 0; i < values.closes.length; i += 1) {
    const high = values.highs[i], low = values.lows[i], close = values.closes[i], volume = values.volumes[i];
    if (high === undefined || low === undefined || close === undefined || volume === undefined) return null;
    const multiplier = moneyFlowMultiplier(high, low, close);
    if (multiplier === null) return null;
    running += multiplier * volume;
    if (!Number.isFinite(running)) return null;
    result.push(running);
  }
  return result;
}

const BATCH8_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'close_to_close_historical_volatility_risk_filter',
    name: 'Close-to-Close Historical Volatility',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 31) return null;
      const returns = logReturnsOf(series.closes).slice(-30);
      if (returns.length < 30 || !isFiniteSeries(returns)) return null;
      const annualised = sampleStdDevOf(returns) * Math.sqrt(ctx.features.periodsPerYear);
      return Number.isFinite(annualised) ? clamp(1 / (1 + annualised), 0, 1) : null;
    },
  },
  {
    id: 'natr_volatility_risk_filter', name: 'Normalized Average True Range (NATR)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      const close = series ? lastOf(series.closes) : undefined;
      if (!series || close === undefined || !(close > 0) || !(ctx.features.atr > 0)) return null;
      const natrPercent = (ctx.features.atr / close) * 100;
      return Number.isFinite(natrPercent) ? clamp(1 / (1 + natrPercent), 0, 1) : null;
    },
  },
  {
    id: 'obv_signal', name: 'On-Balance Volume (OBV)',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 21) return null;
      let obv = 0, totalVolume = 0;
      for (let i = series.closes.length - 20; i < series.closes.length; i += 1) {
        const close = series.closes[i], previous = series.closes[i - 1], volume = series.volumes[i];
        if (close === undefined || previous === undefined || volume === undefined) return null;
        obv += Math.sign(close - previous) * volume;
        totalVolume += volume;
      }
      return bounded(obv, totalVolume);
    },
  },
  {
    id: 'accumulation_distribution_line_signal', name: 'Accumulation/Distribution Line',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 20) return null;
      const adl = accumulationDistribution(series);
      if (!adl) return null;
      const start = Math.max(0, series.volumes.length - 20);
      const volume = series.volumes.slice(start);
      const totalVolume = volume.reduce((sum, value) => sum + value, 0);
      const current = lastOf(adl);
      const previous = adl[Math.max(0, adl.length - 21)];
      if (current === undefined || previous === undefined) return null;
      return bounded(current - previous, totalVolume);
    },
  },
  {
    id: 'chaikin_money_flow_signal', name: 'Chaikin Money Flow (CMF)',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 20) return null;
      let moneyFlowVolume = 0, volume = 0;
      for (let i = series.closes.length - 20; i < series.closes.length; i += 1) {
        const high = series.highs[i], low = series.lows[i], close = series.closes[i], vol = series.volumes[i];
        if (high === undefined || low === undefined || close === undefined || vol === undefined) return null;
        const multiplier = moneyFlowMultiplier(high, low, close);
        if (multiplier === null) return null;
        moneyFlowVolume += multiplier * vol;
        volume += vol;
      }
      return bounded(moneyFlowVolume, volume);
    },
  },
  {
    id: 'chaikin_oscillator_signal', name: 'Chaikin Oscillator',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 20) return null;
      const adl = accumulationDistribution(series);
      if (!adl) return null;
      const fast = lastValue(emaOf(adl, 3));
      const slow = lastValue(emaOf(adl, 10));
      const volume = series.volumes.slice(-20).reduce((sum, value) => sum + value, 0);
      if (fast === null || slow === null) return null;
      return bounded(fast - slow, volume);
    },
  },
  {
    id: 'money_flow_index_signal', name: 'Money Flow Index (MFI)',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      const period = 14;
      if (!series || series.closes.length < period + 1) return null;
      let positive = 0, negative = 0;
      for (let i = series.closes.length - period; i < series.closes.length; i += 1) {
        const typical = series.typical[i], previous = series.typical[i - 1], volume = series.volumes[i];
        if (typical === undefined || previous === undefined || volume === undefined) return null;
        const flow = typical * volume;
        if (typical > previous) positive += flow;
        else if (typical < previous) negative += flow;
      }
      if (positive === 0 && negative === 0) return null;
      const mfi = negative === 0 ? 100 : positive === 0 ? 0 : 100 - 100 / (1 + positive / negative);
      return Number.isFinite(mfi) ? clamp((mfi - 50) / 50, -1, 1) : null;
    },
  },
  {
    id: 'force_index_signal', name: 'Force Index',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 15) return null;
      const force: number[] = [];
      for (let i = 1; i < series.closes.length; i += 1) {
        const close = series.closes[i], previous = series.closes[i - 1], volume = series.volumes[i];
        if (close === undefined || previous === undefined || volume === undefined) return null;
        force.push((close - previous) * volume);
      }
      const smoothed = lastValue(emaOf(force, 13));
      const close = lastOf(series.closes);
      const meanVolume = meanOf(series.volumes.slice(-14));
      if (smoothed === null || close === undefined || !(close > 0) || !(meanVolume > 0)) return null;
      return bounded(smoothed, close * meanVolume * 0.01);
    },
  },
  {
    id: 'ease_of_movement_signal', name: 'Ease of Movement',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 16) return null;
      const eom: number[] = [];
      for (let i = 1; i < series.closes.length; i += 1) {
        const midpoint = series.midpoint[i], previousMidpoint = series.midpoint[i - 1];
        const high = series.highs[i], low = series.lows[i], volume = series.volumes[i];
        if (midpoint === undefined || previousMidpoint === undefined || high === undefined || low === undefined || volume === undefined) return null;
        if (!(volume > 0)) continue;
        const boxRatio = guardedDivide((high - low), volume);
        if (boxRatio === null) continue;
        const value = (midpoint - previousMidpoint) * boxRatio;
        if (!Number.isFinite(value)) return null;
        eom.push(value);
      }
      if (eom.length < 14) return null;
      return clamp(Math.tanh(zScoreLast(eom.slice(-30))), -1, 1);
    },
  },
  {
    id: 'volume_oscillator_signal', name: 'Volume Oscillator',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.volumes.length < 20) return null;
      const fast = lastValue(emaOf(series.volumes, 5));
      const slow = lastValue(emaOf(series.volumes, 20));
      if (fast === null || slow === null || !(slow > 0)) return null;
      return bounded(fast - slow, slow);
    },
  },
  {
    id: 'amihud_illiquidity_risk_filter', name: 'Amihud Illiquidity',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 21) return null;
      const observations: number[] = [];
      for (let i = series.closes.length - 20; i < series.closes.length; i += 1) {
        const close = series.closes[i], previous = series.closes[i - 1], volume = series.volumes[i];
        if (close === undefined || previous === undefined || volume === undefined) return null;
        const dollarVolume = close * volume;
        if (!(dollarVolume > 0)) continue;
        observations.push(Math.abs(Math.log(close / previous)) / dollarVolume);
      }
      if (observations.length < 15) return null;
      const illiquidity = meanOf(observations) * 1e9;
      return Number.isFinite(illiquidity) ? clamp(1 / (1 + illiquidity), 0, 1) : null;
    },
  },
  {
    id: 'roll_spread_estimator_risk_filter', name: 'Roll Spread Estimator',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 32) return null;
      const changes: number[] = [];
      for (let i = series.closes.length - 31; i < series.closes.length; i += 1) {
        const current = series.closes[i], previous = series.closes[i - 1];
        if (current === undefined || previous === undefined) return null;
        changes.push(current - previous);
      }
      const x = changes.slice(1), y = changes.slice(0, -1);
      const xMean = meanOf(x), yMean = meanOf(y);
      let covariance = 0;
      for (let i = 0; i < x.length; i += 1) {
        const xv = x[i], yv = y[i];
        if (xv === undefined || yv === undefined) return null;
        covariance += (xv - xMean) * (yv - yMean);
      }
      covariance /= Math.max(1, x.length - 1);
      if (!(covariance < 0)) return null;
      const close = lastOf(series.closes);
      if (close === undefined || !(close > 0)) return null;
      const spreadBps = (2 * Math.sqrt(-covariance) / close) * 10_000;
      return Number.isFinite(spreadBps) ? clamp(1 / (1 + spreadBps / 10), 0, 1) : null;
    },
  },
  {
    id: 'corwin_schultz_spread_risk_filter', name: 'Corwin-Schultz Spread',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 22) return null;
      const denominator = 3 - 2 * Math.sqrt(2);
      const spreads: number[] = [];
      for (let i = series.closes.length - 20; i < series.closes.length; i += 1) {
        const h1 = series.highs[i - 1], l1 = series.lows[i - 1];
        const h2 = series.highs[i], l2 = series.lows[i];
        if (h1 === undefined || l1 === undefined || h2 === undefined || l2 === undefined) return null;
        if (!(h1 > 0 && l1 > 0 && h2 > 0 && l2 > 0)) return null;
        const beta = Math.pow(Math.log(h1 / l1), 2) + Math.pow(Math.log(h2 / l2), 2);
        const gamma = Math.pow(Math.log(Math.max(h1, h2) / Math.min(l1, l2)), 2);
        const alpha = (Math.sqrt(2 * beta) - Math.sqrt(beta)) / denominator
          - Math.sqrt(gamma / denominator);
        const exponential = Math.exp(Math.max(0, alpha));
        const spread = 2 * (exponential - 1) / (1 + exponential);
        if (!Number.isFinite(spread)) return null;
        spreads.push(clamp(spread, 0, 1));
      }
      const estimatedSpread = meanOf(spreads);
      return Number.isFinite(estimatedSpread)
        ? clamp(1 / (1 + estimatedSpread * 100), 0, 1) : null;
    },
  },
];

export const BATCH8_FORMULA_IDS: readonly string[] = BATCH8_FORMULAS.map((formula) => formula.id);

export function registerBatch8Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH8_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 9 — return-distribution, tail-risk and deterministic resampling filters. */
function empiricalQuantile(values: readonly number[], probability: number): number | null {
  if (values.length === 0 || !isFiniteSeries(values) || !(probability >= 0 && probability <= 1)) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position), upperIndex = Math.ceil(position);
  const lower = sorted[lowerIndex], upper = sorted[upperIndex];
  if (lower === undefined || upper === undefined) return null;
  const fraction = position - lowerIndex;
  const value = lower + (upper - lower) * fraction;
  return Number.isFinite(value) ? value : null;
}

function returnMoments(values: readonly number[]): {
  mean: number; deviation: number; skew: number; excessKurtosis: number;
} | null {
  if (values.length < 30 || !isFiniteSeries(values)) return null;
  const mean = meanOf(values);
  const deviation = sampleStdDevOf(values);
  if (!(deviation > 1e-12) || !Number.isFinite(deviation)) return null;
  let third = 0, fourth = 0;
  for (const value of values) {
    const standardized = (value - mean) / deviation;
    third += standardized ** 3;
    fourth += standardized ** 4;
  }
  const skew = third / values.length;
  const excessKurtosis = fourth / values.length - 3;
  if (!isFiniteSeries([mean, deviation, skew, excessKurtosis])) return null;
  return { mean, deviation, skew, excessKurtosis };
}

function relativeTailSafetyScore(loss: number, deviation: number, horizon = 1): number | null {
  if (!isFiniteSeries([loss, deviation, horizon]) || !(deviation > 0) || !(horizon > 0)) return null;
  const budget = 3 * deviation * Math.sqrt(horizon);
  if (!(budget > 0)) return null;
  return clamp(1 - Math.max(0, loss) / budget, 0, 1);
}

function seededUniform(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function seededNormal(random: () => number): number {
  const u1 = Math.max(random(), 1e-12);
  const u2 = random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function lagAutocorrelation(values: readonly number[], lag: number): number | null {
  if (lag <= 0 || values.length <= lag || !isFiniteSeries(values)) return null;
  const mean = meanOf(values);
  let numerator = 0, denominator = 0;
  for (let i = 0; i < values.length; i += 1) {
    const current = values[i];
    if (current === undefined) return null;
    denominator += (current - mean) ** 2;
    if (i >= lag) {
      const previous = values[i - lag];
      if (previous === undefined) return null;
      numerator += (current - mean) * (previous - mean);
    }
  }
  return denominator > 0 ? clamp(numerator / denominator, -1, 1) : null;
}

const BATCH9_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'parametric_var_risk_filter', name: 'Parametric Variance-Covariance VaR Risk Score',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      const moments = returnMoments(values);
      if (!moments) return null;
      const loss = -(moments.mean - 1.6448536269514722 * moments.deviation);
      return relativeTailSafetyScore(loss, moments.deviation);
    },
  },
  {
    id: 'historical_var_risk_filter', name: 'Historical Simulation VaR Risk Score',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      const deviation = sampleStdDevOf(values);
      const quantile = empiricalQuantile(values, 0.05);
      if (quantile === null) return null;
      return relativeTailSafetyScore(-quantile, deviation);
    },
  },
  {
    id: 'cornish_fisher_var_risk_filter', name: 'Cornish-Fisher VaR Risk Score',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const moments = returnMoments(ctx.features.logReturns.slice(-250));
      if (!moments) return null;
      const z = -1.6448536269514722;
      const z2 = z * z, z3 = z2 * z;
      const adjusted = z
        + ((z2 - 1) * moments.skew) / 6
        + ((z3 - 3 * z) * moments.excessKurtosis) / 24
        - ((2 * z3 - 5 * z) * moments.skew ** 2) / 36;
      const quantile = moments.mean + adjusted * moments.deviation;
      return Number.isFinite(quantile)
        ? relativeTailSafetyScore(-quantile, moments.deviation) : null;
    },
  },
  {
    id: 'monte_carlo_var_risk_filter', name: 'Monte Carlo VaR Risk Score',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const moments = returnMoments(ctx.features.logReturns.slice(-250));
      if (!moments) return null;
      const random = seededUniform(ctx.config.seed ^ 0x4d435641);
      const simulated: number[] = [];
      for (let i = 0; i < 4096; i += 1) {
        const value = moments.mean + moments.deviation * seededNormal(random);
        if (!Number.isFinite(value)) return null;
        simulated.push(value);
      }
      const quantile = empiricalQuantile(simulated, 0.05);
      return quantile === null ? null : relativeTailSafetyScore(-quantile, moments.deviation);
    },
  },
  {
    id: 'cvar_expected_shortfall_risk_filter', name: 'CVaR / Expected Shortfall Risk Score',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      const deviation = sampleStdDevOf(values);
      const quantile = empiricalQuantile(values, 0.05);
      if (quantile === null || !(deviation > 0)) return null;
      const tail = values.filter((value) => value <= quantile);
      if (tail.length === 0) return null;
      return relativeTailSafetyScore(-meanOf(tail), deviation);
    },
  },
  {
    id: 'evt_pot_gpd_risk_filter', name: 'EVT Peaks-over-Threshold GPD Risk Score',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const losses = ctx.features.logReturns.slice(-500).map((value) => -value);
      if (losses.length < 100 || !isFiniteSeries(losses)) return null;
      const threshold = empiricalQuantile(losses, 0.90);
      const deviation = sampleStdDevOf(losses);
      if (threshold === null || !(deviation > 0)) return null;
      const excesses = losses.filter((value) => value > threshold).map((value) => value - threshold);
      if (excesses.length < 10) return null;
      const mean = meanOf(excesses);
      const variance = sampleStdDevOf(excesses) ** 2;
      if (!(mean > 0) || !(variance > 0)) return null;
      const shape = clamp(0.5 * (1 - (mean * mean) / variance), -0.2, 0.45);
      const scale = mean * (1 - shape);
      if (!(scale > 0)) return null;
      const tailRatio = 2; // 90th-percentile threshold to 95th-percentile target.
      const estimatedVaR = Math.abs(shape) < 1e-6
        ? threshold + scale * Math.log(tailRatio)
        : threshold + (scale / shape) * (Math.pow(tailRatio, shape) - 1);
      return Number.isFinite(estimatedVaR)
        ? relativeTailSafetyScore(estimatedVaR, deviation) : null;
    },
  },
  {
    id: 'tail_ratio_risk_filter', name: 'Tail Ratio Risk Balance',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      if (values.length < 60) return null;
      const upper = empiricalQuantile(values, 0.95);
      const lower = empiricalQuantile(values, 0.05);
      if (upper === null || lower === null || !(upper > 0) || !(lower < 0)) return null;
      const ratio = upper / Math.abs(lower);
      return Number.isFinite(ratio) && ratio > 0
        ? clamp(1 / (1 + Math.abs(Math.log(ratio))), 0, 1) : null;
    },
  },
  {
    id: 'ljung_box_risk_filter', name: 'Ljung-Box Autocorrelation Diagnostic',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      const n = values.length, lags = Math.min(10, Math.floor(n / 5));
      if (n < 60 || lags < 2) return null;
      let statistic = 0;
      for (let lag = 1; lag <= lags; lag += 1) {
        const correlation = lagAutocorrelation(values, lag);
        if (correlation === null) return null;
        statistic += (correlation * correlation) / (n - lag);
      }
      statistic *= n * (n + 2);
      // Relative diagnostic against chi-square(10) 5% critical value; not a p-value.
      return Number.isFinite(statistic) ? clamp(1 / (1 + statistic / 18.307), 0, 1) : null;
    },
  },
  {
    id: 'jarque_bera_risk_filter', name: 'Jarque-Bera Normality Diagnostic',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const moments = returnMoments(ctx.features.logReturns.slice(-250));
      if (!moments) return null;
      const n = ctx.features.logReturns.slice(-250).length;
      const statistic = (n / 6) * (
        moments.skew ** 2 + (moments.excessKurtosis ** 2) / 4
      );
      // Relative diagnostic against chi-square(2) 5% critical value; not a p-value.
      return Number.isFinite(statistic) ? clamp(1 / (1 + statistic / 5.991), 0, 1) : null;
    },
  },
  {
    id: 'block_bootstrap_risk_filter', name: 'Block Bootstrap Tail Risk',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      const moments = returnMoments(values);
      if (!moments || values.length < 60) return null;
      const random = seededUniform(ctx.config.seed ^ 0x42424f4f);
      const blockLength = 5, horizon = 24, paths = 512;
      const outcomes: number[] = [];
      for (let path = 0; path < paths; path += 1) {
        let total = 0, steps = 0;
        while (steps < horizon) {
          const start = Math.floor(random() * (values.length - blockLength + 1));
          for (let offset = 0; offset < blockLength && steps < horizon; offset += 1) {
            const value = values[start + offset];
            if (value === undefined) return null;
            total += value;
            steps += 1;
          }
        }
        outcomes.push(total);
      }
      const quantile = empiricalQuantile(outcomes, 0.05);
      return quantile === null
        ? null : relativeTailSafetyScore(-quantile, moments.deviation, horizon);
    },
  },
  {
    id: 'filtered_historical_simulation_risk_filter', name: 'Filtered Historical Simulation Risk Score',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const values = ctx.features.logReturns.slice(-250);
      if (values.length < 60) return null;
      const longVolatility = sampleStdDevOf(values);
      const currentVolatility = sampleStdDevOf(values.slice(-20));
      if (!(longVolatility > 0) || !(currentVolatility > 0)) return null;
      const scale = currentVolatility / longVolatility;
      const filtered = values.map((value) => value * scale);
      const quantile = empiricalQuantile(filtered, 0.05);
      return quantile === null
        ? null : relativeTailSafetyScore(-quantile, currentVolatility);
    },
  },
];

export const BATCH9_FORMULA_IDS: readonly string[] = BATCH9_FORMULAS.map((formula) => formula.id);

export function registerBatch9Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH9_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 10 — dependence, lead/lag and stationarity diagnostics. */
function smallRegressionSse(
  dependent: readonly number[],
  predictors: readonly (readonly number[])[],
): number | null {
  const n = dependent.length, width = predictors.length + 1;
  if (n <= width + 1 || !isFiniteSeries(dependent) ||
      predictors.some((values) => values.length !== n || !isFiniteSeries(values))) return null;
  const matrix = Array.from({ length: width }, () => new Array<number>(width).fill(0));
  const vector = new Array<number>(width).fill(0);
  for (let row = 0; row < n; row += 1) {
    const y = dependent[row];
    if (y === undefined) return null;
    const design = [1, ...predictors.map((values) => values[row] ?? Number.NaN)];
    if (!isFiniteSeries(design)) return null;
    for (let i = 0; i < width; i += 1) {
      const xi = design[i];
      if (xi === undefined) return null;
      vector[i] = (vector[i] ?? 0) + xi * y;
      for (let j = 0; j < width; j += 1) {
        const xj = design[j];
        if (xj === undefined) return null;
        const targetRow = matrix[i];
        if (!targetRow) return null;
        targetRow[j] = (targetRow[j] ?? 0) + xi * xj;
      }
    }
  }
  for (let pivot = 0; pivot < width; pivot += 1) {
    let best = pivot;
    for (let row = pivot + 1; row < width; row += 1) {
      if (Math.abs(matrix[row]?.[pivot] ?? 0) > Math.abs(matrix[best]?.[pivot] ?? 0)) best = row;
    }
    const pivotValue = matrix[best]?.[pivot];
    if (pivotValue === undefined || Math.abs(pivotValue) < 1e-12) return null;
    [matrix[pivot], matrix[best]] = [matrix[best] ?? [], matrix[pivot] ?? []];
    [vector[pivot], vector[best]] = [vector[best] ?? 0, vector[pivot] ?? 0];
    const divisor = matrix[pivot]?.[pivot];
    if (divisor === undefined || Math.abs(divisor) < 1e-12) return null;
    for (let col = pivot; col < width; col += 1) {
      const row = matrix[pivot];
      if (!row) return null;
      const currentValue = row[col];
      if (currentValue === undefined) return null;
      row[col] = currentValue / divisor;
    }
    vector[pivot] = (vector[pivot] ?? 0) / divisor;
    for (let rowIndex = 0; rowIndex < width; rowIndex += 1) {
      if (rowIndex === pivot) continue;
      const factor = matrix[rowIndex]?.[pivot];
      if (factor === undefined) return null;
      for (let col = pivot; col < width; col += 1) {
        const row = matrix[rowIndex], pivotRow = matrix[pivot];
        if (!row || !pivotRow) return null;
        const currentValue = row[col], pivotColumnValue = pivotRow[col];
        if (currentValue === undefined || pivotColumnValue === undefined) return null;
        row[col] = currentValue - factor * pivotColumnValue;
      }
      vector[rowIndex] = (vector[rowIndex] ?? 0) - factor * (vector[pivot] ?? 0);
    }
  }
  let sse = 0;
  for (let row = 0; row < n; row += 1) {
    const y = dependent[row];
    if (y === undefined) return null;
    let fitted = vector[0] ?? 0;
    for (let col = 0; col < predictors.length; col += 1) {
      const coefficient = vector[col + 1], value = predictors[col]?.[row];
      if (coefficient === undefined || value === undefined) return null;
      fitted += coefficient * value;
    }
    sse += (y - fitted) ** 2;
  }
  return Number.isFinite(sse) ? sse : null;
}

function distanceCorrelation(x: readonly number[], y: readonly number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 30 || !isFiniteSeries(x.slice(-n)) || !isFiniteSeries(y.slice(-n))) return null;
  const xs = x.slice(-Math.min(n, 100)), ys = y.slice(-Math.min(n, 100));
  const size = xs.length;
  const dx = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const dy = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const rowX = new Array<number>(size).fill(0), rowY = new Array<number>(size).fill(0);
  let grandX = 0, grandY = 0;
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j < size; j += 1) {
      const xv = xs[i], xw = xs[j], yv = ys[i], yw = ys[j];
      if (xv === undefined || xw === undefined || yv === undefined || yw === undefined) return null;
      const xDistance = Math.abs(xv - xw), yDistance = Math.abs(yv - yw);
      dx[i]![j] = xDistance; dy[i]![j] = yDistance;
      rowX[i] = (rowX[i] ?? 0) + xDistance;
      rowY[i] = (rowY[i] ?? 0) + yDistance;
      grandX += xDistance; grandY += yDistance;
    }
  }
  grandX /= size * size; grandY /= size * size;
  for (let i = 0; i < size; i += 1) {
    rowX[i] = (rowX[i] ?? 0) / size;
    rowY[i] = (rowY[i] ?? 0) / size;
  }
  let covariance = 0, varianceX = 0, varianceY = 0;
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j < size; j += 1) {
      const a = (dx[i]?.[j] ?? 0) - (rowX[i] ?? 0) - (rowX[j] ?? 0) + grandX;
      const b = (dy[i]?.[j] ?? 0) - (rowY[i] ?? 0) - (rowY[j] ?? 0) + grandY;
      covariance += a * b;
      varianceX += a * a;
      varianceY += b * b;
    }
  }
  const scale = size * size;
  covariance /= scale; varianceX /= scale; varianceY /= scale;
  if (!(varianceX > 0) || !(varianceY > 0)) return null;
  return clamp(Math.sqrt(Math.max(0, covariance) / Math.sqrt(varianceX * varianceY)), 0, 1);
}

function normalizedMutualInformation(x: readonly number[], y: readonly number[], bins = 10): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 30) return null;
  const xs = x.slice(-n), ys = y.slice(-n);
  if (!isFiniteSeries(xs) || !isFiniteSeries(ys)) return null;
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  if (!(maxX > minX) || !(maxY > minY)) return null;
  const joint = Array.from({ length: bins }, () => new Array<number>(bins).fill(0));
  const marginalX = new Array<number>(bins).fill(0), marginalY = new Array<number>(bins).fill(0);
  for (let i = 0; i < n; i += 1) {
    const xv = xs[i], yv = ys[i];
    if (xv === undefined || yv === undefined) return null;
    const bx = Math.min(bins - 1, Math.floor(((xv - minX) / (maxX - minX)) * bins));
    const by = Math.min(bins - 1, Math.floor(((yv - minY) / (maxY - minY)) * bins));
    joint[bx]![by] = (joint[bx]![by] ?? 0) + 1;
    marginalX[bx] = (marginalX[bx] ?? 0) + 1;
    marginalY[by] = (marginalY[by] ?? 0) + 1;
  }
  let mutualInformation = 0, entropyX = 0, entropyY = 0;
  for (const count of marginalX) {
    if (count > 0) { const p = count / n; entropyX -= p * Math.log(p); }
  }
  for (const count of marginalY) {
    if (count > 0) { const p = count / n; entropyY -= p * Math.log(p); }
  }
  for (let bx = 0; bx < bins; bx += 1) {
    for (let by = 0; by < bins; by += 1) {
      const count = joint[bx]?.[by] ?? 0;
      if (count === 0) continue;
      const pxy = count / n;
      const px = (marginalX[bx] ?? 0) / n, py = (marginalY[by] ?? 0) / n;
      if (px > 0 && py > 0) mutualInformation += pxy * Math.log(pxy / (px * py));
    }
  }
  const denominator = Math.sqrt(entropyX * entropyY);
  return denominator > 0 && Number.isFinite(mutualInformation)
    ? clamp(mutualInformation / denominator, 0, 1) : null;
}

function kpssLevelStatistic(values: readonly number[]): number | null {
  if (values.length < 60 || !isFiniteSeries(values)) return null;
  const residuals = values.map((value) => value - meanOf(values));
  const cumulative: number[] = [];
  let running = 0;
  for (const value of residuals) { running += value; cumulative.push(running); }
  const n = values.length;
  const bandwidth = Math.min(10, Math.floor(4 * Math.pow(n / 100, 2 / 9)));
  let longRunVariance = residuals.reduce((sum, value) => sum + value * value, 0) / n;
  for (let lag = 1; lag <= bandwidth; lag += 1) {
    let covariance = 0;
    for (let i = lag; i < n; i += 1) {
      const current = residuals[i], previous = residuals[i - lag];
      if (current === undefined || previous === undefined) return null;
      covariance += current * previous;
    }
    covariance /= n;
    const weight = 1 - lag / (bandwidth + 1);
    longRunVariance += 2 * weight * covariance;
  }
  const partialSumSquares = cumulative.reduce((sum, value) => sum + value * value, 0);
  const statistic = partialSumSquares / (n * n * longRunVariance);
  return longRunVariance > 0 && Number.isFinite(statistic) ? statistic : null;
}

const BATCH10_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'kpss_level_stationarity_risk_filter', name: 'KPSS Level-Stationarity Diagnostic',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const logPrices = ctx.features.closes.slice(-250).map((value) => Math.log(value));
      if (logPrices.some((value) => !Number.isFinite(value))) return null;
      const statistic = kpssLevelStatistic(logPrices);
      // Relative score against the KPSS 5% level-stationarity critical value; not a p-value.
      return statistic === null ? null : clamp(1 / (1 + statistic / 0.463), 0, 1);
    },
  },
  {
    id: 'distance_correlation_risk_filter', name: 'Distance Correlation Dependence',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const correlation = distanceCorrelation(
        ctx.features.assetAlignedReturns, ctx.features.benchmarkReturns,
      );
      return correlation === null ? null : clamp(1 - correlation, 0, 1);
    },
  },
  {
    id: 'mutual_information_risk_filter', name: 'Histogram Mutual Information Dependence',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const information = normalizedMutualInformation(
        ctx.features.assetAlignedReturns, ctx.features.benchmarkReturns, 10,
      );
      return information === null ? null : clamp(1 - information, 0, 1);
    },
  },
  {
    id: 'granger_causality_risk_filter', name: 'One-Lag Granger Causality Diagnostic',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const size = Math.min(ctx.features.assetAlignedReturns.length, ctx.features.benchmarkReturns.length);
      if (size < 80) return null;
      const asset = ctx.features.assetAlignedReturns.slice(-Math.min(size, 250));
      const benchmark = ctx.features.benchmarkReturns.slice(-Math.min(size, 250));
      const dependent = asset.slice(1);
      const assetLag = asset.slice(0, -1);
      const benchmarkLag = benchmark.slice(0, -1);
      const restricted = smallRegressionSse(dependent, [assetLag]);
      const unrestricted = smallRegressionSse(dependent, [assetLag, benchmarkLag]);
      if (restricted === null || unrestricted === null || !(unrestricted > 1e-14)) return null;
      const degrees = dependent.length - 3;
      if (!(degrees > 0)) return null;
      const fStatistic = Math.max(0, (restricted - unrestricted) / (unrestricted / degrees));
      return Number.isFinite(fStatistic) ? clamp(1 / (1 + fStatistic / 3.84), 0, 1) : null;
    },
  },
  {
    id: 'lead_lag_correlation_risk_filter', name: 'Lead-Lag Cross-Correlation Diagnostic',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const asset = ctx.features.assetAlignedReturns;
      const benchmark = ctx.features.benchmarkReturns;
      const size = Math.min(asset.length, benchmark.length);
      if (size < 60) return null;
      let strongest = 0;
      for (let lag = -5; lag <= 5; lag += 1) {
        const startAsset = Math.max(0, lag);
        const startBenchmark = Math.max(0, -lag);
        const length = size - Math.abs(lag);
        if (length < 50) continue;
        const x = asset.slice(startAsset, startAsset + length);
        const y = benchmark.slice(startBenchmark, startBenchmark + length);
        const regression = linearRegressionOf(y, x);
        if (!regression || !Number.isFinite(regression.correlation)) continue;
        strongest = Math.max(strongest, Math.abs(regression.correlation));
      }
      return clamp(1 - strongest, 0, 1);
    },
  },
];

export const BATCH10_FORMULA_IDS: readonly string[] = BATCH10_FORMULAS.map((formula) => formula.id);

export function registerBatch10Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH10_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 11 — downside performance and OHLCV exit-risk metrics. */
function downsideDeviation(values: readonly number[], target = 0): number | null {
  if (values.length < 20 || !isFiniteSeries(values)) return null;
  let sumSquares = 0;
  for (const value of values) sumSquares += Math.min(0, value - target) ** 2;
  const deviation = Math.sqrt(sumSquares / values.length);
  return Number.isFinite(deviation) ? deviation : null;
}



interface StrategyEquityMetrics {
  readonly maxDrawdown: number;
  readonly averageDrawdown: number;
  readonly ulcerIndexPercent: number;
  readonly calmarRatio: number | null;
  readonly sharpeRatio: number | null;
}

function strategyEquityMetrics(ctx: FormulaContext): StrategyEquityMetrics | null {
  const curve = ctx.equityCurve;
  if (!curve || curve.length < 31) return null;
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  const equity: number[] = [];
  const timestamps: number[] = [];
  for (const point of curve) {
    if (!Number.isFinite(point.timestamp) || point.timestamp <= previousTimestamp ||
        !Number.isFinite(point.equity) || !(point.equity > 0)) return null;
    previousTimestamp = point.timestamp;
    equity.push(point.equity);
    timestamps.push(point.timestamp);
  }
  const first = equity[0], last = lastOf(equity);
  const firstTime = timestamps[0], lastTime = lastOf(timestamps);
  if (first === undefined || last === undefined || firstTime === undefined || lastTime === undefined) return null;
  const returns = logReturnsOf(equity);
  if (returns.length < 30 || !isFiniteSeries(returns)) return null;
  let peak = first;
  const drawdowns: number[] = [];
  for (const value of equity) {
    peak = Math.max(peak, value);
    const drawdown = peak > 0 ? (peak - value) / peak : Number.NaN;
    if (!Number.isFinite(drawdown)) return null;
    drawdowns.push(clamp(drawdown, 0, 1));
  }
  const maxDrawdown = Math.max(...drawdowns);
  const underwater = drawdowns.filter((value) => value > 0);
  const averageDrawdown = underwater.length > 0 ? meanOf(underwater) : 0;
  const ulcerIndexPercent = Math.sqrt(meanOf(drawdowns.map((value) => value * value))) * 100;
  const elapsedMs = lastTime - firstTime;
  const averageIntervalMs = elapsedMs / Math.max(1, timestamps.length - 1);
  if (!(elapsedMs > 0) || !(averageIntervalMs > 0)) return null;
  const periodsPerYear = (365.25 * 86_400_000) / averageIntervalMs;
  const deviation = sampleStdDevOf(returns);
  const sharpeRatio = deviation > 1e-12
    ? (meanOf(returns) / deviation) * Math.sqrt(periodsPerYear) : null;
  const elapsedYears = elapsedMs / (365.25 * 86_400_000);
  const cagr = elapsedYears >= 30 / 365.25
    ? Math.pow(last / first, 1 / elapsedYears) - 1 : null;
  const calmarRatio = cagr === null
    ? null
    : maxDrawdown > 1e-12 ? cagr / maxDrawdown : cagr > 0 ? 20 : null;
  if (!Number.isFinite(maxDrawdown) || !Number.isFinite(averageDrawdown) ||
      !Number.isFinite(ulcerIndexPercent) ||
      (sharpeRatio !== null && !Number.isFinite(sharpeRatio)) ||
      (calmarRatio !== null && !Number.isFinite(calmarRatio))) return null;
  return { maxDrawdown, averageDrawdown, ulcerIndexPercent, calmarRatio, sharpeRatio };
}


function equityCurveReturns(ctx: FormulaContext): number[] | null {
  const curve = ctx.equityCurve;
  if (!curve || curve.length < 31) return null;
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  const equity: number[] = [];
  for (const point of curve) {
    if (!Number.isFinite(point.timestamp) || point.timestamp <= previousTimestamp ||
        !Number.isFinite(point.equity) || !(point.equity > 0)) return null;
    previousTimestamp = point.timestamp;
    equity.push(point.equity);
  }
  const returns = logReturnsOf(equity);
  return returns.length >= 30 && isFiniteSeries(returns) ? returns : null;
}


const BATCH11_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'downside_deviation_risk_filter', name: 'Downside Deviation Risk Score',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const returns = ctx.features.logReturns.slice(-60);
      const downside = downsideDeviation(returns);
      if (downside === null || !(downside > 0)) return null;
      const annualised = downside * Math.sqrt(ctx.features.periodsPerYear);
      return Number.isFinite(annualised) ? clamp(1 / (1 + annualised), 0, 1) : null;
    },
  },
  {
    id: 'sortino_ratio_signal', name: 'Sortino Ratio',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const returns = equityCurveReturns(ctx)?.slice(-60);
      if (!returns) return null;
      const downside = downsideDeviation(returns);
      if (downside === null || !(downside > 0)) return null;
      const ratio = (meanOf(returns) / downside) * Math.sqrt(ctx.features.periodsPerYear);
      return Number.isFinite(ratio) ? clamp(Math.tanh(ratio / 3), -1, 1) : null;
    },
  },
  {
    id: 'omega_ratio_signal', name: 'Omega Ratio (Threshold 0)',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const returns = equityCurveReturns(ctx)?.slice(-120);
      if (!returns || returns.length < 30 || !isFiniteSeries(returns)) return null;
      let gains = 0, losses = 0;
      for (const value of returns) {
        if (value > 0) gains += value;
        else if (value < 0) losses -= value;
      }
      if (gains === 0 && losses === 0) return null;
      if (losses === 0) return 1;
      if (gains === 0) return -1;
      const ratio = gains / losses;
      return Number.isFinite(ratio) && ratio > 0 ? clamp(Math.tanh(Math.log(ratio)), -1, 1) : null;
    },
  },
  {
    id: 'gain_to_pain_ratio_signal', name: 'Gain-to-Pain Ratio',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const returns = ctx.features.logReturns.slice(-120);
      if (returns.length < 30 || !isFiniteSeries(returns)) return null;
      const total = returns.reduce((sum, value) => sum + value, 0);
      const pain = returns.reduce((sum, value) => sum + Math.max(0, -value), 0);
      if (!(pain > 0)) return total > 0 ? 1 : null;
      const ratio = total / pain;
      return Number.isFinite(ratio) ? clamp(Math.tanh(ratio), -1, 1) : null;
    },
  },
  {
    id: 'upside_potential_ratio_signal', name: 'Upside Potential Ratio',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const returns = ctx.features.logReturns.slice(-60);
      const downside = downsideDeviation(returns);
      if (downside === null || !(downside > 0)) return null;
      const upside = meanOf(returns.map((value) => Math.max(0, value)));
      const ratio = upside / downside;
      return Number.isFinite(ratio) ? clamp(Math.tanh(ratio / 3), -1, 1) : null;
    },
  },
  {
    id: 'chandelier_exit_risk_filter', name: 'Chandelier Exit Distance Risk Filter',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      const period = 22;
      if (!series || series.closes.length < period || !(ctx.features.atr > 0)) return null;
      const close = lastOf(series.closes);
      const average = smaOf(series.closes, 20);
      const highest = extremeOf(series.highs, period, true);
      const lowest = extremeOf(series.lows, period, false);
      if (close === undefined || average === null || highest === null || lowest === null) return null;
      const stop = close >= average
        ? highest - 3 * ctx.features.atr
        : lowest + 3 * ctx.features.atr;
      const distanceInAtr = close >= average
        ? (close - stop) / ctx.features.atr
        : (stop - close) / ctx.features.atr;
      return Number.isFinite(distanceInAtr) ? clamp(distanceInAtr / 3, 0, 1) : null;
    },
  },
];

export const BATCH11_FORMULA_IDS: readonly string[] = BATCH11_FORMULAS.map((formula) => formula.id);

export function registerBatch11Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH11_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 12 — augmented unit-root and ARCH diagnostics. */
function augmentedAdfTStatistic(logPrices: readonly number[]): number | null {
  if (logPrices.length < 100 || !isFiniteSeries(logPrices)) return null;
  const differences: number[] = [];
  for (let i = 1; i < logPrices.length; i += 1) {
    const current = logPrices[i], previous = logPrices[i - 1];
    if (current === undefined || previous === undefined) return null;
    differences.push(current - previous);
  }
  const dependent = differences.slice(1);
  const laggedLevel = logPrices.slice(1, -1);
  const laggedDifference = differences.slice(0, -1);
  const controlFitLevel = linearRegressionOf(laggedDifference, laggedLevel);
  const controlFitDependent = linearRegressionOf(laggedDifference, dependent);
  if (!controlFitLevel || !controlFitDependent) return null;
  const residualizedLevel: number[] = [];
  const residualizedDependent: number[] = [];
  for (let i = 0; i < dependent.length; i += 1) {
    const level = laggedLevel[i], change = laggedDifference[i], target = dependent[i];
    if (level === undefined || change === undefined || target === undefined) return null;
    residualizedLevel.push(level - (controlFitLevel.intercept + controlFitLevel.slope * change));
    residualizedDependent.push(target - (controlFitDependent.intercept + controlFitDependent.slope * change));
  }
  let cross = 0, sumSquares = 0;
  for (let i = 0; i < residualizedLevel.length; i += 1) {
    const x = residualizedLevel[i], y = residualizedDependent[i];
    if (x === undefined || y === undefined) return null;
    cross += x * y;
    sumSquares += x * x;
  }
  if (!(sumSquares > 1e-14)) return null;
  const gamma = cross / sumSquares;
  let sse = 0;
  for (let i = 0; i < residualizedLevel.length; i += 1) {
    const x = residualizedLevel[i], y = residualizedDependent[i];
    if (x === undefined || y === undefined) return null;
    sse += (y - gamma * x) ** 2;
  }
  const degrees = dependent.length - 3;
  if (!(degrees > 0)) return null;
  const standardError = Math.sqrt((sse / degrees) / sumSquares);
  const statistic = gamma / standardError;
  return Number.isFinite(statistic) ? statistic : null;
}

const BATCH12_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'augmented_adf_stationarity_risk_filter', name: 'Augmented Dickey-Fuller (1 lag) Diagnostic',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const logPrices = ctx.features.closes.slice(-250).map((value) => Math.log(value));
      const statistic = augmentedAdfTStatistic(logPrices);
      // Approximate 5% constant-only reference; this is a score, not a MacKinnon p-value.
      return statistic === null ? null : clamp(1 / (1 + Math.exp(statistic + 2.86)), 0, 1);
    },
  },
  {
    id: 'arch_lm_heteroskedasticity_risk_filter', name: 'Engle ARCH-LM (5 lags) Diagnostic',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const returns = ctx.features.logReturns.slice(-250);
      if (returns.length < 100 || !isFiniteSeries(returns)) return null;
      const squared = returns.map((value) => value * value);
      const dependent = squared.slice(5);
      const predictors = Array.from({ length: 5 }, (_, lag) => (
        squared.slice(5 - lag - 1, squared.length - lag - 1)
      ));
      const residualSumSquares = smallRegressionSse(dependent, predictors);
      if (residualSumSquares === null) return null;
      const mean = meanOf(dependent);
      const totalSumSquares = dependent.reduce((sum, value) => sum + (value - mean) ** 2, 0);
      if (!(totalSumSquares > 1e-16)) return null;
      const rSquared = clamp(1 - residualSumSquares / totalSumSquares, 0, 1);
      const lm = dependent.length * rSquared;
      // Relative score against chi-square(5) 5% reference; not a p-value.
      return Number.isFinite(lm) ? clamp(1 / (1 + lm / 11.07), 0, 1) : null;
    },
  },
];

export const BATCH12_FORMULA_IDS: readonly string[] = BATCH12_FORMULAS.map((formula) => formula.id);

export function registerBatch12Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH12_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 13 — timestamp-aligned pair cointegration and residual diagnostics. */
function alignedLogPricePairs(ctx: FormulaContext): {
  asset: number[]; benchmark: number[];
} | null {
  const benchmarkByTime = new Map<number, number>();
  for (const candle of ctx.benchmarkCandles) {
    if (!Number.isFinite(candle.openTime) || !(candle.close > 0) || !Number.isFinite(candle.close)) continue;
    if (benchmarkByTime.has(candle.openTime)) return null;
    benchmarkByTime.set(candle.openTime, candle.close);
  }
  const rows: { time: number; asset: number; benchmark: number }[] = [];
  const seen = new Set<number>();
  for (const candle of ctx.candles) {
    if (!Number.isFinite(candle.openTime) || !(candle.close > 0) || !Number.isFinite(candle.close)) continue;
    if (seen.has(candle.openTime)) return null;
    seen.add(candle.openTime);
    const benchmark = benchmarkByTime.get(candle.openTime);
    if (benchmark === undefined) continue;
    rows.push({
      time: candle.openTime,
      asset: Math.log(candle.close),
      benchmark: Math.log(benchmark),
    });
  }
  rows.sort((left, right) => left.time - right.time);
  if (rows.length < 100) return null;
  return {
    asset: rows.map((row) => row.asset),
    benchmark: rows.map((row) => row.benchmark),
  };
}

function pairResiduals(ctx: FormulaContext): number[] | null {
  const pairs = alignedLogPricePairs(ctx);
  if (!pairs) return null;
  const regression = linearRegressionOf(pairs.benchmark, pairs.asset);
  if (!regression || !Number.isFinite(regression.slope) || !Number.isFinite(regression.intercept)) return null;
  const residuals = pairs.asset.map((value, index) => (
    value - (regression.intercept + regression.slope * (pairs.benchmark[index] ?? Number.NaN))
  ));
  return isFiniteSeries(residuals) ? residuals : null;
}

const BATCH13_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'engle_granger_cointegration_risk_filter', name: 'Engle-Granger Cointegration Diagnostic',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const residuals = pairResiduals(ctx);
      if (!residuals) return null;
      const statistic = augmentedAdfTStatistic(residuals);
      // Approximate two-series Engle-Granger 5% reference; no MacKinnon p-value is emitted.
      return statistic === null ? null : clamp(1 / (1 + Math.exp(statistic + 3.34)), 0, 1);
    },
  },
  {
    id: 'cointegrated_pair_spread_zscore_signal', name: 'Cointegrated Pair Spread Z-Score',
    role: 'SIGNAL', weight: 1.0,
    evaluate: (ctx) => {
      const residuals = pairResiduals(ctx);
      if (!residuals) return null;
      const statistic = augmentedAdfTStatistic(residuals);
      if (statistic === null || statistic > -3.34) return null;
      const zScore = zScoreLast(residuals);
      return Number.isFinite(zScore) ? clamp(-Math.tanh(zScore / 2), -1, 1) : null;
    },
  },
  {
    id: 'ou_pair_half_life_risk_filter', name: 'Ornstein-Uhlenbeck Pair Spread Half-Life',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const residuals = pairResiduals(ctx);
      if (!residuals || residuals.length < 100) return null;
      const regression = linearRegressionOf(residuals.slice(0, -1), residuals.slice(1));
      if (!regression || !(regression.slope > 0 && regression.slope < 1)) return null;
      const halfLife = Math.LN2 / -Math.log(regression.slope);
      return Number.isFinite(halfLife) ? clamp(1 / (1 + halfLife / 60), 0, 1) : null;
    },
  },
];

export const BATCH13_FORMULA_IDS: readonly string[] = BATCH13_FORMULAS.map((formula) => formula.id);

export function registerBatch13Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH13_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'mean_reversion_statarb',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 14 — adaptive pair hedge diagnostics from timestamp-aligned prices. */
const BATCH14_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'kalman_pair_spread_signal', name: 'Kalman Adaptive Pair Spread Signal',
    role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const pairs = alignedLogPricePairs(ctx);
      if (!pairs || pairs.asset.length < 120) return null;
      const initialAsset = pairs.asset.slice(0, 40);
      const initialBenchmark = pairs.benchmark.slice(0, 40);
      const initialFit = linearRegressionOf(initialBenchmark, initialAsset);
      if (!initialFit) return null;
      const initialResiduals = initialAsset.map((value, index) => (
        value - (initialFit.intercept + initialFit.slope * (initialBenchmark[index] ?? Number.NaN))
      ));
      const observationVariance = sampleStdDevOf(initialResiduals) ** 2;
      if (!(observationVariance > 1e-12) || !Number.isFinite(observationVariance)) return null;
      const processVariance = observationVariance * 1e-5;
      let alpha = initialFit.intercept, beta = initialFit.slope;
      let p00 = 1, p01 = 0, p11 = 1;
      const innovations: number[] = [];
      for (let i = 40; i < pairs.asset.length; i += 1) {
        const y = pairs.asset[i], x = pairs.benchmark[i];
        if (y === undefined || x === undefined) return null;
        p00 += processVariance; p11 += processVariance;
        const predicted = alpha + beta * x;
        const innovation = y - predicted;
        const px0 = p00 + p01 * x;
        const px1 = p01 + p11 * x;
        const innovationVariance = p00 + 2 * p01 * x + p11 * x * x + observationVariance;
        if (!(innovationVariance > 1e-14) || !Number.isFinite(innovationVariance)) return null;
        const k0 = px0 / innovationVariance, k1 = px1 / innovationVariance;
        alpha += k0 * innovation;
        beta += k1 * innovation;
        const oldP00 = p00, oldP01 = p01, oldP11 = p11;
        p00 = oldP00 - k0 * px0;
        p01 = oldP01 - k0 * px1;
        p11 = oldP11 - k1 * px1;
        if (!isFiniteSeries([alpha, beta, p00, p01, p11, innovation])) return null;
        innovations.push(innovation);
      }
      if (innovations.length < 60) return null;
      const zScore = zScoreLast(innovations.slice(-60));
      return Number.isFinite(zScore) ? clamp(-Math.tanh(zScore / 2), -1, 1) : null;
    },
  },
  {
    id: 'rolling_ols_hedge_stability_risk_filter', name: 'Rolling OLS Hedge-Ratio Stability',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const pairs = alignedLogPricePairs(ctx);
      const window = 60, windows = 4;
      if (!pairs || pairs.asset.length < window * windows) return null;
      const slopes: number[] = [];
      for (let block = windows; block >= 1; block -= 1) {
        const end = pairs.asset.length - (block - 1) * window;
        const start = end - window;
        const regression = linearRegressionOf(
          pairs.benchmark.slice(start, end), pairs.asset.slice(start, end),
        );
        if (!regression || !Number.isFinite(regression.slope)) return null;
        slopes.push(regression.slope);
      }
      const mean = meanOf(slopes), deviation = sampleStdDevOf(slopes);
      if (!Number.isFinite(mean) || !Number.isFinite(deviation)) return null;
      return clamp(1 / (1 + deviation / Math.max(Math.abs(mean), 0.05)), 0, 1);
    },
  },
];

export const BATCH14_FORMULA_IDS: readonly string[] = BATCH14_FORMULAS.map((formula) => formula.id);

export function registerBatch14Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH14_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'mean_reversion_statarb',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 15 — live order-book snapshot factors (no historical OFI claims). */
function bookSideNotional(levels: readonly OrderBookLevel[]): number | null {
  if (levels.length === 0) return null;
  let total = 0;
  for (const level of levels.slice(0, 10)) {
    if (!Number.isFinite(level.price) || !Number.isFinite(level.qty) ||
        !(level.price > 0) || !(level.qty >= 0)) return null;
    total += level.price * level.qty;
  }
  return Number.isFinite(total) && total > 0 ? total : null;
}

function topOfBook(ctx: FormulaContext): {
  bid: number; bidQty: number; ask: number; askQty: number;
} | null {
  const bid = ctx.ticker?.bidPrice ?? ctx.orderBook?.bids[0]?.price;
  const bidQty = ctx.ticker?.bidQty ?? ctx.orderBook?.bids[0]?.qty;
  const ask = ctx.ticker?.askPrice ?? ctx.orderBook?.asks[0]?.price;
  const askQty = ctx.ticker?.askQty ?? ctx.orderBook?.asks[0]?.qty;
  if (!isFiniteSeries([bid ?? Number.NaN, bidQty ?? Number.NaN, ask ?? Number.NaN, askQty ?? Number.NaN]) ||
      !(bid! > 0) || !(ask! > 0) || !(bidQty! > 0) || !(askQty! > 0) || ask! < bid!) return null;
  return { bid: bid!, bidQty: bidQty!, ask: ask!, askQty: askQty! };
}

const BATCH15_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'order_book_imbalance_signal', name: 'Order Book Imbalance (Top 10 Notional)',
    role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      if (!ctx.orderBook) return null;
      const bids = bookSideNotional(ctx.orderBook.bids);
      const asks = bookSideNotional(ctx.orderBook.asks);
      if (bids === null || asks === null) return null;
      return bounded(bids - asks, bids + asks);
    },
  },
  {
    id: 'microprice_deviation_signal', name: 'Microprice Deviation Signal',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const top = topOfBook(ctx);
      if (!top) return null;
      const mid = (top.bid + top.ask) / 2;
      const microprice = (
        top.ask * top.bidQty + top.bid * top.askQty
      ) / (top.bidQty + top.askQty);
      const deviationBps = ((microprice - mid) / mid) * 10_000;
      return Number.isFinite(deviationBps) ? clamp(Math.tanh(deviationBps / 10), -1, 1) : null;
    },
  },
  {
    id: 'orderbook_spread_risk_filter', name: 'Order Book Bid-Ask Spread Risk Filter',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const top = topOfBook(ctx);
      if (!top) return null;
      const mid = (top.bid + top.ask) / 2;
      const spreadBps = ((top.ask - top.bid) / mid) * 10_000;
      return Number.isFinite(spreadBps)
        ? clamp(1 / (1 + spreadBps / Math.max(ctx.config.maxSpreadBps, 1)), 0, 1) : null;
    },
  },
  {
    id: 'orderbook_depth_liquidity_risk_filter', name: 'Order Book Depth Liquidity Score',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      if (!ctx.orderBook) return null;
      const bids = bookSideNotional(ctx.orderBook.bids);
      const asks = bookSideNotional(ctx.orderBook.asks);
      if (bids === null || asks === null || !(ctx.config.minBookLiquidityUsd > 0)) return null;
      return clamp((bids + asks) / ctx.config.minBookLiquidityUsd, 0, 1);
    },
  },
];

export const BATCH15_FORMULA_IDS: readonly string[] = BATCH15_FORMULAS.map((formula) => formula.id);

export function registerBatch15Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH15_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 16 — explicit SIZING outputs; never folded into directional alpha. */
function continuousKellyFraction(returns: readonly number[], fraction: number, cap: number): number | null {
  if (returns.length < 30 || !isFiniteSeries(returns) || !(fraction > 0)) return null;
  const mean = meanOf(returns);
  const variance = sampleStdDevOf(returns) ** 2;
  if (!(variance > 1e-12) || !Number.isFinite(variance)) return null;
  const fullKelly = mean / variance;
  return Number.isFinite(fullKelly) ? clamp(fullKelly * fraction, 0, cap) : null;
}

const BATCH16_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'continuous_kelly_thorp_sizing', name: 'Continuous Kelly (Thorp) Position Fraction',
    role: 'SIZING', weight: 0.8,
    evaluate: (ctx) => continuousKellyFraction(
      ctx.features.logReturns.slice(-250), 1, ctx.config.kellyCap,
    ),
  },
  {
    id: 'fractional_kelly_equity_sizing', name: 'Fractional Kelly (Half-Kelly, Strategy EQ)',
    role: 'SIZING', weight: 0.8,
    evaluate: (ctx) => {
      const returns = equityCurveReturns(ctx);
      return returns ? continuousKellyFraction(returns.slice(-250), 0.5, ctx.config.kellyCap) : null;
    },
  },
  {
    id: 'volatility_targeting_sizing', name: 'Volatility Targeting Position Fraction',
    role: 'SIZING', weight: 0.8,
    evaluate: (ctx) => {
      if (!(ctx.config.targetAnnualVolatility > 0) ||
          !(ctx.features.annualisedVolatility > 1e-12)) return null;
      const fraction = ctx.config.targetAnnualVolatility / ctx.features.annualisedVolatility;
      return Number.isFinite(fraction) ? clamp(fraction, 0, ctx.config.kellyCap) : null;
    },
  },
  {
    id: 'atr_position_sizing', name: 'ATR-Based Fixed-Risk Position Fraction',
    role: 'SIZING', weight: 0.9,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      const close = series ? lastOf(series.closes) : undefined;
      if (!series || close === undefined || !(close > 0) ||
          !(ctx.features.atr > 0) || !(ctx.config.atrMultiplier > 0) ||
          !(ctx.config.riskBudgetFraction > 0)) return null;
      const stopDistanceFraction = (ctx.features.atr * ctx.config.atrMultiplier) / close;
      if (!(stopDistanceFraction > 0)) return null;
      const positionFraction = ctx.config.riskBudgetFraction / stopDistanceFraction;
      return Number.isFinite(positionFraction)
        ? clamp(positionFraction, 0, ctx.config.kellyCap) : null;
    },
  },
];

export const BATCH16_FORMULA_IDS: readonly string[] = BATCH16_FORMULAS.map((formula) => formula.id);

export function registerBatch16Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH16_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: 'SIZING',
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 17 — strategy-equity drawdown and risk-adjusted performance. */
const BATCH17_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'maximum_drawdown_risk_filter', name: 'Maximum Drawdown (Strategy EQ)',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const metrics = strategyEquityMetrics(ctx);
      return metrics ? clamp(1 - metrics.maxDrawdown, 0, 1) : null;
    },
  },
  {
    id: 'average_drawdown_risk_filter', name: 'Average Underwater Drawdown (Strategy EQ)',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const metrics = strategyEquityMetrics(ctx);
      return metrics ? clamp(1 - metrics.averageDrawdown, 0, 1) : null;
    },
  },
  {
    id: 'calmar_ratio_risk_filter', name: 'Calmar Ratio (CAGR / Maximum Drawdown)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const ratio = strategyEquityMetrics(ctx)?.calmarRatio;
      return ratio === null || ratio === undefined
        ? null : clamp(0.5 + 0.5 * Math.tanh(ratio / 3), 0, 1);
    },
  },
  {
    id: 'ulcer_index_risk_filter', name: 'Ulcer Index (Strategy EQ)',
    role: 'RISK_FILTER', weight: 0.7,
    evaluate: (ctx) => {
      const ulcer = strategyEquityMetrics(ctx)?.ulcerIndexPercent;
      return ulcer === undefined ? null : clamp(1 / (1 + ulcer / 10), 0, 1);
    },
  },
  {
    id: 'equity_sharpe_ratio_risk_filter', name: 'Sharpe Ratio (Strategy EQ)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const sharpe = strategyEquityMetrics(ctx)?.sharpeRatio;
      return sharpe === null || sharpe === undefined
        ? null : clamp(0.5 + 0.5 * Math.tanh(sharpe / 3), 0, 1);
    },
  },
];

export const BATCH17_FORMULA_IDS: readonly string[] = BATCH17_FORMULAS.map((formula) => formula.id);

export function registerBatch17Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH17_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 18 — provenance-aligned long-only portfolio allocation weights. */
function alignedPortfolioReturns(ctx: FormulaContext): number[][] | null {
  const peerEntries = Object.entries(ctx.peerCandles)
    .filter(([symbol]) => symbol !== ctx.symbol)
    .sort(([a], [b]) => a.localeCompare(b));
  const entries: [string, readonly Candle[]][] = [
    [ctx.symbol, ctx.candles],
    ...peerEntries,
  ];
  const unique = new Set<string>();
  const series = entries.filter(([symbol, candles]) => {
    if (!symbol || unique.has(symbol) || candles.length === 0) return false;
    unique.add(symbol);
    return true;
  });
  if (series.length < 2 || series.length > 10) return null;
  const maps = series.map(([, candles]) => {
    const map = new Map<number, number>();
    for (const candle of candles) {
      if (!Number.isFinite(candle.openTime) || !(candle.close > 0) || !Number.isFinite(candle.close) ||
          map.has(candle.openTime)) return null;
      map.set(candle.openTime, candle.close);
    }
    return map;
  });
  if (maps.some((map) => map === null)) return null;
  const validMaps = maps as Map<number, number>[];
  const commonTimes = [...validMaps[0]!.keys()]
    .filter((time) => validMaps.every((map) => map.has(time)))
    .sort((a, b) => a - b)
    .slice(-121);
  const intervalMs: Readonly<Record<TimeframeId, number>> = {
    M5: 300_000, M15: 900_000, M30: 1_800_000,
    H1: 3_600_000, H4: 14_400_000, D1: 86_400_000,
  };
  if (commonTimes.length < 61 ||
      commonTimes.some((time, index) => index > 0 && time - (commonTimes[index - 1] ?? time) !== intervalMs[ctx.timeframe])) {
    return null;
  }
  const returns = validMaps.map((map) => {
    const prices = commonTimes.map((time) => map.get(time) ?? Number.NaN);
    return logReturnsOf(prices);
  });
  return returns.every((values) => values.length === commonTimes.length - 1 && isFiniteSeries(values))
    ? returns : null;
}

function portfolioCovariance(returns: readonly (readonly number[])[]): number[][] | null {
  const n = returns.length;
  if (n < 2 || returns.some((values) => values.length < 60 || !isFiniteSeries(values))) return null;
  const means = returns.map((values) => meanOf(values));
  const covariance = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const left = returns[i], right = returns[j];
      if (!left || !right) return null;
      let sum = 0;
      for (let k = 0; k < left.length; k += 1) {
        const x = left[k], y = right[k];
        if (x === undefined || y === undefined) return null;
        sum += (x - (means[i] ?? 0)) * (y - (means[j] ?? 0));
      }
      covariance[i]![j] = sum / (left.length - 1);
    }
  }
  return covariance.every((row, index) => isFiniteSeries(row) && (row[index] ?? 0) > 0) ? covariance : null;
}

function projectPortfolioSimplex(values: readonly number[]): number[] | null {
  if (values.length < 2 || !isFiniteSeries(values)) return null;
  const sorted = [...values].sort((a, b) => b - a);
  let cumulative = 0, rho = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    const value = sorted[i];
    if (value === undefined) return null;
    cumulative += value;
    if (value - (cumulative - 1) / (i + 1) > 0) rho = i;
  }
  if (rho < 0) return null;
  const theta = (sorted.slice(0, rho + 1).reduce((sum, value) => sum + value, 0) - 1) / (rho + 1);
  return values.map((value) => Math.max(0, value - theta));
}

function portfolioWeights(
  covariance: readonly (readonly number[])[],
  means: readonly number[],
  method: 'minimum-variance' | 'markowitz' | 'risk-parity',
  riskAversion: number,
): number[] | null {
  const n = covariance.length;
  if (n < 2 || covariance.some((row) => row.length !== n || !isFiniteSeries(row))) return null;
  const maxVariance = Math.max(...covariance.map((row, i) => row[i] ?? 0));
  if (!(maxVariance > 1e-14)) return null;
  let weights = new Array<number>(n).fill(1 / n);
  const iterations = method === 'risk-parity' ? 300 : 500;
  const step = method === 'markowitz'
    ? 0.15 / (maxVariance * Math.max(riskAversion, 1) * n)
    : 0.15 / (maxVariance * n);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const marginal = covariance.map((row) => row.reduce(
      (sum, value, index) => sum + value * (weights[index] ?? 0), 0,
    ));
    if (method === 'risk-parity') {
      const portfolioVariance = weights.reduce(
        (sum, weight, index) => sum + weight * (marginal[index] ?? 0), 0,
      );
      if (!(portfolioVariance > 1e-14)) return null;
      const targetContribution = portfolioVariance / n;
      const next = weights.map((weight, index) => {
        const contribution = weight * (marginal[index] ?? 0);
        return contribution > 1e-14 ? weight * targetContribution / contribution : Number.NaN;
      });
      if (!isFiniteSeries(next)) return null;
      const total = next.reduce((sum, value) => sum + value, 0);
      if (!(total > 0)) return null;
      weights = next.map((value) => value / total);
    } else {
      const next = weights.map((weight, index) => (
        weight + step * ((method === 'markowitz' ? (means[index] ?? 0) : 0) -
          (method === 'markowitz' ? riskAversion : 1) * 2 * (marginal[index] ?? 0))
      ));
      const projected = projectPortfolioSimplex(next);
      if (!projected) return null;
      weights = projected;
    }
  }
  return isFiniteSeries(weights) && weights.every((weight) => weight >= 0 && weight <= 1)
    ? weights : null;
}

const BATCH18_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'inverse_volatility_portfolio_sizing', name: 'Inverse-Volatility Portfolio Weight',
    role: 'SIZING', weight: 0.8,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      if (!returns) return null;
      const volatilities = returns.map((values) => sampleStdDevOf(values));
      if (volatilities.some((value) => !(value > 1e-12))) return null;
      const inverse = volatilities.map((value) => 1 / value);
      const total = inverse.reduce((sum, value) => sum + value, 0);
      return total > 0 ? clamp((inverse[0] ?? 0) / total, 0, 1) : null;
    },
  },
  {
    id: 'risk_parity_portfolio_sizing', name: 'Equal Risk Contribution Portfolio Weight',
    role: 'SIZING', weight: 0.9,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      const covariance = returns ? portfolioCovariance(returns) : null;
      const weights = covariance ? portfolioWeights(covariance, returns!.map(meanOf), 'risk-parity', 1) : null;
      return weights ? clamp(weights[0] ?? 0, 0, 1) : null;
    },
  },
  {
    id: 'minimum_variance_portfolio_sizing', name: 'Long-Only Minimum Variance Portfolio Weight',
    role: 'SIZING', weight: 0.9,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      const covariance = returns ? portfolioCovariance(returns) : null;
      const weights = covariance ? portfolioWeights(covariance, returns!.map(meanOf), 'minimum-variance', 1) : null;
      return weights ? clamp(weights[0] ?? 0, 0, 1) : null;
    },
  },
  {
    id: 'markowitz_mean_variance_sizing', name: 'Long-Only Markowitz Mean-Variance Weight',
    role: 'SIZING', weight: 0.9,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      const covariance = returns ? portfolioCovariance(returns) : null;
      const weights = covariance
        ? portfolioWeights(covariance, returns!.map(meanOf), 'markowitz', ctx.config.portfolioRiskAversion)
        : null;
      return weights ? clamp(weights[0] ?? 0, 0, 1) : null;
    },
  },
];

export const BATCH18_FORMULA_IDS: readonly string[] = BATCH18_FORMULAS.map((formula) => formula.id);

export function registerBatch18Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH18_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: 'SIZING',
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 19 — Binance aggregate-trade order-flow and volume-profile factors. */
function recentTradePrints(ctx: FormulaContext): readonly TradePrint[] | null {
  const trades = ctx.trades;
  if (!trades || trades.length < 50) return null;
  const selected = trades.slice(-2000);
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  let previousId = Number.NEGATIVE_INFINITY;
  for (const trade of selected) {
    if (!Number.isFinite(trade.id) || !Number.isFinite(trade.timestamp) ||
        !Number.isFinite(trade.price) || !Number.isFinite(trade.quantity) ||
        !(trade.price > 0) || !(trade.quantity > 0) || typeof trade.isBuyerMaker !== 'boolean' ||
        trade.timestamp < previousTimestamp ||
        (trade.timestamp === previousTimestamp && trade.id < previousId)) return null;
    previousTimestamp = trade.timestamp;
    previousId = trade.id;
  }
  const latest = selected[selected.length - 1];
  if (!latest || !Number.isFinite(ctx.now) || latest.timestamp > ctx.now + 5_000 ||
      ctx.now - latest.timestamp > 180_000) return null;
  return selected;
}

function tradeSideVolume(trades: readonly TradePrint[]): { buy: number; sell: number } {
  let buy = 0, sell = 0;
  for (const trade of trades) {
    if (trade.isBuyerMaker) sell += trade.quantity;
    else buy += trade.quantity;
  }
  return { buy, sell };
}

function vpinFromTrades(trades: readonly TradePrint[], bucketCount = 50): number | null {
  const totalVolume = trades.reduce((sum, trade) => sum + trade.quantity, 0);
  if (!(totalVolume > 0) || trades.length < bucketCount) return null;
  const bucketSize = totalVolume / bucketCount;
  let current = 0, buy = 0, sell = 0;
  const imbalances: number[] = [];
  for (const trade of trades) {
    let remaining = trade.quantity;
    const buyerInitiated = !trade.isBuyerMaker;
    while (remaining > 1e-12 && imbalances.length < bucketCount) {
      const capacity = bucketSize - current;
      const amount = Math.min(remaining, capacity);
      if (buyerInitiated) buy += amount;
      else sell += amount;
      current += amount;
      remaining -= amount;
      if (current >= bucketSize - 1e-10) {
        imbalances.push(Math.abs(buy - sell) / bucketSize);
        current = 0; buy = 0; sell = 0;
      }
    }
    if (imbalances.length >= bucketCount) break;
  }
  return imbalances.length >= Math.max(20, Math.floor(bucketCount * 0.8))
    ? clamp(meanOf(imbalances), 0, 1) : null;
}

const BATCH19_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'cumulative_volume_delta_signal', name: 'Cumulative Volume Delta (Aggregate Trades)',
    role: 'SIGNAL', weight: 0.9,
    evaluate: (ctx) => {
      const trades = recentTradePrints(ctx);
      if (!trades) return null;
      const { buy, sell } = tradeSideVolume(trades);
      const total = buy + sell;
      return total > 0 ? clamp((buy - sell) / total, -1, 1) : null;
    },
  },
  {
    id: 'trade_count_imbalance_signal', name: 'AggTrade Count Imbalance',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const trades = recentTradePrints(ctx);
      if (!trades) return null;
      const buy = trades.filter((trade) => !trade.isBuyerMaker).length;
      const sell = trades.length - buy;
      return trades.length > 0 ? clamp((buy - sell) / trades.length, -1, 1) : null;
    },
  },
  {
    id: 'vpin_risk_filter', name: 'Volume-Synchronized Probability of Informed Trading',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const trades = recentTradePrints(ctx);
      const vpin = trades ? vpinFromTrades(trades) : null;
      return vpin === null ? null : clamp(1 - vpin, 0, 1);
    },
  },
  {
    id: 'kyle_lambda_risk_filter', name: "Kyle's Lambda Aggregate-Trade Impact Diagnostic",
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const trades = recentTradePrints(ctx);
      if (!trades || trades.length < 60) return null;
      const signedVolume: number[] = [], priceReturns: number[] = [];
      for (let i = 1; i < trades.length; i += 1) {
        const previous = trades[i - 1], current = trades[i];
        if (!previous || !current) return null;
        signedVolume.push((current.isBuyerMaker ? -1 : 1) * current.quantity);
        priceReturns.push(Math.log(current.price / previous.price));
      }
      const regression = linearRegressionOf(signedVolume, priceReturns);
      if (!regression) return null;
      const meanVolume = meanOf(signedVolume.map(Math.abs));
      const meanAbsReturn = meanOf(priceReturns.map(Math.abs));
      if (!(meanVolume > 0) || !(meanAbsReturn > 1e-12)) return null;
      const normalizedImpact = Math.abs(regression.slope) * meanVolume / meanAbsReturn;
      return Number.isFinite(normalizedImpact)
        ? clamp(1 / (1 + normalizedImpact), 0, 1) : null;
    },
  },
  {
    id: 'aggtrade_vwap_deviation_signal', name: 'Rolling Aggregate-Trade VWAP Deviation',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const trades = recentTradePrints(ctx);
      if (!trades) return null;
      let notional = 0, volume = 0;
      for (const trade of trades) {
        notional += trade.price * trade.quantity;
        volume += trade.quantity;
      }
      if (!(volume > 0)) return null;
      const vwap = notional / volume;
      const last = trades[trades.length - 1]?.price;
      if (last === undefined || !(vwap > 0)) return null;
      const deviationBps = ((last - vwap) / vwap) * 10_000;
      return Number.isFinite(deviationBps) ? clamp(Math.tanh(deviationBps / 20), -1, 1) : null;
    },
  },
  {
    id: 'rolling_volume_profile_poc_signal', name: 'Rolling Trade Volume Profile POC Deviation',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const trades = recentTradePrints(ctx);
      if (!trades) return null;
      const prices = trades.map((trade) => trade.price);
      const minimum = Math.min(...prices), maximum = Math.max(...prices);
      if (!(maximum > minimum)) return null;
      const bins = 50, volumes = new Array<number>(bins).fill(0);
      for (const trade of trades) {
        const index = Math.min(bins - 1, Math.floor(((trade.price - minimum) / (maximum - minimum)) * bins));
        volumes[index] = (volumes[index] ?? 0) + trade.quantity;
      }
      let pointOfControl = 0, maxVolume = 0;
      for (let i = 0; i < bins; i += 1) {
        if ((volumes[i] ?? 0) > maxVolume) { maxVolume = volumes[i] ?? 0; pointOfControl = i; }
      }
      const totalVolume = volumes.reduce((sum, value) => sum + value, 0);
      if (!(maxVolume > 0) || !(totalVolume > 0)) return null;
      let valueAreaLow = pointOfControl, valueAreaHigh = pointOfControl, valueAreaVolume = maxVolume;
      while (valueAreaVolume < totalVolume * 0.7 && (valueAreaLow > 0 || valueAreaHigh < bins - 1)) {
        const below = valueAreaLow > 0 ? (volumes[valueAreaLow - 1] ?? 0) : -1;
        const above = valueAreaHigh < bins - 1 ? (volumes[valueAreaHigh + 1] ?? 0) : -1;
        if (above >= below) {
          valueAreaHigh += 1;
          valueAreaVolume += Math.max(0, above);
        } else {
          valueAreaLow -= 1;
          valueAreaVolume += Math.max(0, below);
        }
      }
      const range = maximum - minimum;
      const poc = minimum + ((pointOfControl + 0.5) / bins) * range;
      const val = minimum + (valueAreaLow / bins) * range;
      const vah = minimum + ((valueAreaHigh + 1) / bins) * range;
      const last = trades[trades.length - 1]?.price;
      if (last === undefined || !(poc > 0) || !(val > 0) || !(vah >= val)) return null;
      const reference = last < val ? val : last > vah ? vah : poc;
      return clamp(Math.tanh(((reference - last) / poc) * 100), -1, 1);
    },
  },
];

export const BATCH19_FORMULA_IDS: readonly string[] = BATCH19_FORMULAS.map((formula) => formula.id);

export function registerBatch19Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH19_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 20 — public USDM funding, open-interest and long/short sentiment. */
function validDerivatives(ctx: FormulaContext): DerivativesSnapshot | null {
  const data = ctx.derivatives;
  if (!data || !Number.isFinite(data.updatedAt) || data.updatedAt <= 0 ||
      ctx.now - data.updatedAt > 5 * 60_000 || data.updatedAt > ctx.now + 60_000) return null;
  return data;
}

const BATCH20_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'funding_rate_raw_signal', name: 'Perpetual Funding Rate (Raw) Contrarian Signal',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const data = validDerivatives(ctx);
      const latest = data?.fundingRates[data.fundingRates.length - 1];
      return latest && Number.isFinite(latest.rate)
        ? clamp(-Math.tanh(latest.rate * 10_000), -1, 1) : null;
    },
  },
  {
    id: 'funding_rate_zscore_signal', name: 'Funding Rate Z-Score Contrarian Signal',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const data = validDerivatives(ctx);
      if (!data || data.fundingRates.length < 20) return null;
      const rates = data.fundingRates.slice(-100).map((point) => point.rate);
      const zScore = zScoreLast(rates);
      return Number.isFinite(zScore) ? clamp(-Math.tanh(zScore / 2), -1, 1) : null;
    },
  },
  {
    id: 'open_interest_delta_signal', name: 'Open Interest Delta with Price Confirmation',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const data = validDerivatives(ctx);
      if (!data || data.openInterest.length < 2) return null;
      const latest = data.openInterest[data.openInterest.length - 1];
      const previous = data.openInterest[data.openInterest.length - 2];
      if (!latest || !previous || !(previous.value > 0)) return null;
      const delta = latest.value / previous.value - 1;
      const priceDirection = Math.sign(meanOf(ctx.features.logReturns.slice(-12)));
      return Number.isFinite(delta) && priceDirection !== 0
        ? clamp(Math.tanh(delta * 20) * priceDirection, -1, 1) : null;
    },
  },
  {
    id: 'oi_volume_ratio_signal', name: 'Open Interest to Rolling Base Volume Ratio',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const data = validDerivatives(ctx);
      const latest = data?.openInterest[data.openInterest.length - 1];
      const volumes = ctx.features.volumes.slice(-120);
      if (volumes.length < 60) return null;
      const volume24h = volumes.reduce((sum, value) => sum + value, 0);
      if (!latest || !(volume24h > 0) || !(latest.value > 0)) return null;
      const ratio = latest.value / volume24h;
      return Number.isFinite(ratio) && ratio > 0 ? clamp(Math.tanh(Math.log(ratio)), -1, 1) : null;
    },
  },
  {
    id: 'long_short_account_ratio_signal', name: 'Global Long-Short Account Ratio Contrarian Signal',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const data = validDerivatives(ctx);
      const latest = data?.longShortRatios[data.longShortRatios.length - 1];
      return latest && latest.ratio > 0
        ? clamp(-Math.tanh(Math.log(latest.ratio)), -1, 1) : null;
    },
  },
];

export const BATCH20_FORMULA_IDS: readonly string[] = BATCH20_FORMULAS.map((formula) => formula.id);

export function registerBatch20Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH20_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: 'SIGNAL',
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 21 — short-horizon depth history diagnostics. */
function validOrderBookHistory(ctx: FormulaContext): readonly OrderBookHistoryPoint[] | null {
  const history = ctx.orderBookHistory;
  if (!history || history.length < 20) return null;
  const selected = history.slice(-120);
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const point of selected) {
    if (!Number.isFinite(point.timestamp) || point.timestamp <= previousTimestamp ||
        !point.orderBook || point.orderBook.bids.length === 0 || point.orderBook.asks.length === 0) return null;
    previousTimestamp = point.timestamp;
    const bids = point.orderBook.bids, asks = point.orderBook.asks;
    for (let i = 0; i < bids.length; i += 1) {
      const level = bids[i];
      if (!level || !Number.isFinite(level.price) || !Number.isFinite(level.qty) ||
          !(level.price > 0) || level.qty < 0 || (i > 0 && level.price > (bids[i - 1]?.price ?? Infinity))) return null;
    }
    for (let i = 0; i < asks.length; i += 1) {
      const level = asks[i];
      if (!level || !Number.isFinite(level.price) || !Number.isFinite(level.qty) ||
          !(level.price > 0) || level.qty < 0 || (i > 0 && level.price < (asks[i - 1]?.price ?? -Infinity))) return null;
    }
    if ((bids[0]?.price ?? 0) >= (asks[0]?.price ?? 0)) return null;
  }
  const latest = selected[selected.length - 1];
  if (!latest || latest.timestamp > ctx.now + 5_000 || ctx.now - latest.timestamp > 60_000) return null;
  for (let i = 1; i < selected.length; i += 1) {
    const current = selected[i], previous = selected[i - 1];
    if (!current || !previous || current.timestamp - previous.timestamp > 60_000) return null;
  }
  return selected;
}

function bestLevel(book: OrderBook, side: 'bid' | 'ask'): OrderBookLevel | null {
  return side === 'bid' ? book.bids[0] ?? null : book.asks[0] ?? null;
}

function bookOrderFlowImbalance(history: readonly OrderBookHistoryPoint[]): number | null {
  let totalImbalance = 0, totalScale = 0;
  for (let i = 1; i < history.length; i += 1) {
    const current = history[i], previous = history[i - 1];
    if (!current || !previous) return null;
    const bid = bestLevel(current.orderBook, 'bid');
    const previousBid = bestLevel(previous.orderBook, 'bid');
    const ask = bestLevel(current.orderBook, 'ask');
    const previousAsk = bestLevel(previous.orderBook, 'ask');
    if (!bid || !previousBid || !ask || !previousAsk) return null;
    const bidFlow = bid.price > previousBid.price ? bid.qty
      : bid.price === previousBid.price ? bid.qty - previousBid.qty : -previousBid.qty;
    const askFlow = ask.price < previousAsk.price ? ask.qty
      : ask.price === previousAsk.price ? ask.qty - previousAsk.qty : -previousAsk.qty;
    totalImbalance += bidFlow - askFlow;
    totalScale += bid.qty + previousBid.qty + ask.qty + previousAsk.qty;
  }
  return totalScale > 0 && Number.isFinite(totalImbalance)
    ? clamp(totalImbalance / totalScale, -1, 1) : null;
}

function simulatedBookSlippageBps(
  book: OrderBook,
  side: 'buy' | 'sell',
  targetNotionalUsd: number,
): number | null {
  const levels = side === 'buy' ? book.asks : book.bids;
  let remaining = targetNotionalUsd, executedQuantity = 0, executedNotional = 0;
  for (const level of levels) {
    const availableNotional = level.price * level.qty;
    if (!(availableNotional > 0)) continue;
    const takeNotional = Math.min(remaining, availableNotional);
    executedNotional += takeNotional;
    executedQuantity += takeNotional / level.price;
    remaining -= takeNotional;
    if (remaining <= targetNotionalUsd * 1e-9) break;
  }
  if (remaining > targetNotionalUsd * 1e-9 || !(executedQuantity > 0)) return null;
  const vwap = executedNotional / executedQuantity;
  const bestBid = book.bids[0]?.price, bestAsk = book.asks[0]?.price;
  if (bestBid === undefined || bestAsk === undefined || !(bestBid > 0) || !(bestAsk > bestBid)) return null;
  const mid = (bestBid + bestAsk) / 2;
  const slippage = side === 'buy' ? (vwap - mid) / mid : (mid - vwap) / mid;
  const bps = slippage * 10_000;
  return Number.isFinite(bps) && bps >= 0 ? bps : null;
}

const BATCH21_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'order_flow_imbalance_signal', name: 'Best-Quote Order Flow Imbalance (Rolling Depth Snapshots)',
    role: 'SIGNAL', weight: 0.8,
    evaluate: (ctx) => {
      const history = validOrderBookHistory(ctx);
      return history ? bookOrderFlowImbalance(history) : null;
    },
  },
  {
    id: 'depth_to_slippage_curve_risk_filter', name: 'Depth-to-Slippage Curve (USD 1k / 5k / 10k)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const history = validOrderBookHistory(ctx);
      const latest = history?.[history.length - 1];
      if (!latest) return null;
      const notionals = [1_000, 5_000, 10_000];
      const slippages = notionals.flatMap((notional) => {
        const buy = simulatedBookSlippageBps(latest.orderBook, 'buy', notional);
        const sell = simulatedBookSlippageBps(latest.orderBook, 'sell', notional);
        return buy === null || sell === null ? [] : [buy, sell];
      });
      if (slippages.length !== notionals.length * 2 || !isFiniteSeries(slippages)) return null;
      const averageSlippageBps = meanOf(slippages);
      return clamp(1 / (1 + averageSlippageBps / 5), 0, 1);
    },
  },
];

export const BATCH21_FORMULA_IDS: readonly string[] = BATCH21_FORMULAS.map((formula) => formula.id);

export function registerBatch21Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH21_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}



/* Batch 22 — closed paper-trade expectancy and ruin diagnostics. */
function validPaperTradeHistory(ctx: FormulaContext): readonly PaperTradeOutcome[] | null {
  const history = ctx.paperTradeHistory;
  if (!history || history.length < 20) return null;
  const selected = history.slice(-200);
  for (const trade of selected) {
    if (!Number.isFinite(trade.pnlUsd) || !Number.isFinite(trade.pnlPctOnMargin) ||
        !Number.isFinite(trade.marginUsd) || !(trade.marginUsd > 0) ||
        !Number.isFinite(trade.openedAt) || !Number.isFinite(trade.closedAt) ||
        trade.closedAt <= trade.openedAt || trade.closedAt > ctx.now + 5_000 ||
        ctx.now - trade.closedAt > 90 * 24 * 60 * 60_000) return null;
  }
  return [...selected].sort((left, right) => left.closedAt - right.closedAt);
}

function paperProfitFactor(history: readonly PaperTradeOutcome[]): number | null {
  const grossProfit = history.reduce((sum, trade) => sum + Math.max(0, trade.pnlUsd), 0);
  const grossLoss = history.reduce((sum, trade) => sum + Math.max(0, -trade.pnlUsd), 0);
  if (!Number.isFinite(grossProfit) || !Number.isFinite(grossLoss) || grossProfit + grossLoss <= 0) return null;
  if (grossLoss === 0) return grossProfit > 0 ? 1 : null;
  const ratio = grossProfit / grossLoss;
  return Number.isFinite(ratio) && ratio >= 0 ? clamp(ratio / (1 + ratio), 0, 1) : null;
}

function paperExpectancyScore(history: readonly PaperTradeOutcome[]): number | null {
  const expectancyPct = meanOf(history.map((trade) => trade.pnlPctOnMargin));
  return Number.isFinite(expectancyPct) ? clamp(0.5 + 0.5 * Math.tanh(expectancyPct / 5), 0, 1) : null;
}

function paperRiskOfRuinSurvival(
  history: readonly PaperTradeOutcome[],
  equityCurve: readonly EquityPoint[] | undefined,
): number | null {
  const startingEquity = equityCurve?.[0]?.equity;
  if (!startingEquity || !(startingEquity > 0) || !Number.isFinite(startingEquity)) return null;
  const returns = history.map((trade) => trade.pnlUsd / startingEquity);
  if (!isFiniteSeries(returns) || returns.length < 20) return null;
  let seed = 0x6d2b79f5;
  for (const value of returns) {
    seed = (Math.imul(seed ^ Math.floor(Math.abs(value) * 1e9), 1_664_525) + 1_013_904_223) >>> 0;
  }
  const paths = 1_000, horizon = 100;
  let ruinCount = 0;
  for (let path = 0; path < paths; path += 1) {
    let equity = 1;
    for (let step = 0; step < horizon; step += 1) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const sample = returns[seed % returns.length];
      if (sample === undefined) return null;
      equity += sample;
      if (equity <= 0.5) {
        ruinCount += 1;
        break;
      }
    }
  }
  return clamp(1 - ruinCount / paths, 0, 1);
}

const BATCH22_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'paper_profit_factor_risk_filter', name: 'Paper Strategy Profit Factor',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const history = validPaperTradeHistory(ctx);
      return history ? paperProfitFactor(history) : null;
    },
  },
  {
    id: 'paper_expectancy_risk_filter', name: 'Paper Strategy Expectancy',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const history = validPaperTradeHistory(ctx);
      return history ? paperExpectancyScore(history) : null;
    },
  },
  {
    id: 'paper_risk_of_ruin_risk_filter', name: 'Paper Strategy Risk-of-Ruin Survival Score',
    role: 'RISK_FILTER', weight: 0.9,
    evaluate: (ctx) => {
      const history = validPaperTradeHistory(ctx);
      return history ? paperRiskOfRuinSurvival(history, ctx.equityCurve) : null;
    },
  },
];

export const BATCH22_FORMULA_IDS: readonly string[] = BATCH22_FORMULAS.map((formula) => formula.id);

export function registerBatch22Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH22_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: 'RISK_FILTER',
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}


/* Batch 23 — hierarchical allocation, beta exposure and paper EQ/trade statistics. */
interface HrpNode {
  readonly members: readonly number[];
  readonly left: HrpNode | null;
  readonly right: HrpNode | null;
}

/**
 * Correlation distance from provenance-aligned multi-asset returns. The asset
 * order is the batch-18 portfolio order (current symbol first); no synthetic
 * series are introduced when peers are missing.
 */
function hrpDistanceMatrix(returns: readonly (readonly number[])[]): number[][] | null {
  const n = returns.length;
  if (n < 2 || n > 10 || returns.some((series) => series.length < 60 || !isFiniteSeries(series))) return null;
  const means = returns.map(meanOf);
  const deviations = returns.map((series, index) => series.map((value) => value - (means[index] ?? 0)));
  const norms = deviations.map((series) => Math.sqrt(series.reduce((sum, value) => sum + value * value, 0)));
  if (norms.some((norm) => !(norm > 1e-14))) return null;
  const length = deviations[0]?.length ?? 0;
  const distances = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      let dot = 0;
      for (let t = 0; t < length; t += 1) {
        dot += (deviations[i]?.[t] ?? 0) * (deviations[j]?.[t] ?? 0);
      }
      const correlation = clamp(dot / ((norms[i] ?? 1) * (norms[j] ?? 1)), -1, 1);
      if (!Number.isFinite(correlation)) return null;
      const distance = Math.sqrt(Math.max(0, 0.5 * (1 - correlation)));
      distances[i]![j] = distance;
      distances[j]![i] = distance;
    }
  }
  return distances;
}

/** Agglomerative single-linkage dendrogram with deterministic lowest-index tie-break. */
function hrpDendrogram(distances: readonly (readonly number[])[]): HrpNode | null {
  const n = distances.length;
  if (n < 2 || distances.some((row) => row.length !== n || !isFiniteSeries(row))) return null;
  const nodes: HrpNode[] = Array.from({ length: n }, (_, index) => ({ members: [index], left: null, right: null }));
  let active = new Set<number>(nodes.map((_, index) => index));
  const clusterDistance = (a: number, b: number): number => {
    let minimum = Number.POSITIVE_INFINITY;
    for (const i of nodes[a]?.members ?? []) {
      for (const j of nodes[b]?.members ?? []) {
        const distance = distances[i]?.[j];
        if (distance === undefined) return Number.NaN;
        minimum = Math.min(minimum, distance);
      }
    }
    return minimum;
  };
  while (active.size > 1) {
    const ids = [...active].sort((a, b) => a - b);
    let first = -1, second = -1, best = Number.POSITIVE_INFINITY;
    for (let x = 0; x < ids.length; x += 1) {
      for (let y = x + 1; y < ids.length; y += 1) {
        const distance = clusterDistance(ids[x]!, ids[y]!);
        if (distance < best) {
          best = distance;
          first = ids[x]!;
          second = ids[y]!;
        }
      }
    }
    const left = nodes[first], right = nodes[second];
    if (!left || !right || !Number.isFinite(best)) return null;
    nodes.push({
      members: [...left.members, ...right.members].sort((a, b) => a - b),
      left,
      right,
    });
    active = new Set([...active].filter((id) => id !== first && id !== second));
    active.add(nodes.length - 1);
  }
  const rootId = [...active][0];
  return rootId === undefined ? null : nodes[rootId] ?? null;
}

function inverseVarianceWeights(indices: readonly number[], covariance: readonly (readonly number[])[]): number[] | null {
  const variances: number[] = [];
  for (const index of indices) {
    const variance = covariance[index]?.[index];
    if (variance === undefined || !(variance > 1e-14) || !Number.isFinite(variance)) return null;
    variances.push(variance);
  }
  const inverse = variances.map((value) => 1 / value);
  const total = inverse.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return null;
  return inverse.map((value) => value / total);
}

function clusterVariance(
  indices: readonly number[],
  weights: readonly number[],
  covariance: readonly (readonly number[])[],
): number | null {
  let variance = 0;
  for (let a = 0; a < indices.length; a += 1) {
    for (let b = 0; b < indices.length; b += 1) {
      const left = indices[a], right = indices[b];
      const cell = left === undefined || right === undefined ? undefined : covariance[left]?.[right];
      if (cell === undefined) return null;
      variance += (weights[a] ?? 0) * (weights[b] ?? 0) * cell;
    }
  }
  return Number.isFinite(variance) && variance > 0 ? variance : null;
}

/** Recursive bisection on the dendrogram: each branch gets inverse-variance weights scaled by its sibling variance. */
function hrpWeightsForNode(node: HrpNode, covariance: readonly (readonly number[])[]): number[] | null {
  if (node.members.length === 1) return [1];
  const left = node.left, right = node.right;
  if (!left || !right) return null;
  const leftWeights = inverseVarianceWeights(left.members, covariance);
  const rightWeights = inverseVarianceWeights(right.members, covariance);
  if (!leftWeights || !rightWeights) return null;
  const leftVariance = clusterVariance(left.members, leftWeights, covariance);
  const rightVariance = clusterVariance(right.members, rightWeights, covariance);
  if (leftVariance === null || rightVariance === null) return null;
  const leftScale = rightVariance / (leftVariance + rightVariance);
  const leftSub = hrpWeightsForNode(left, covariance);
  const rightSub = hrpWeightsForNode(right, covariance);
  if (!leftSub || !rightSub) return null;
  const byIndex = new Map<number, number>();
  left.members.forEach((index, position) => byIndex.set(index, (leftSub[position] ?? 0) * leftScale));
  right.members.forEach((index, position) => byIndex.set(index, (rightSub[position] ?? 0) * (1 - leftScale)));
  const weights: number[] = [];
  for (const index of node.members) {
    const weight = byIndex.get(index);
    if (weight === undefined) return null;
    weights.push(weight);
  }
  return isFiniteSeries(weights) ? weights : null;
}

function probabilisticSharpe(ctx: FormulaContext): number | null {
  const returns = equityCurveReturns(ctx)?.slice(-250);
  const curve = ctx.equityCurve;
  if (!returns || returns.length < 60 || !curve || curve.length < returns.length + 1) return null;
  const start = curve[curve.length - returns.length - 1]?.timestamp;
  const end = curve[curve.length - 1]?.timestamp;
  if (start === undefined || end === undefined || !(end > start)) return null;
  const averageIntervalMs = (end - start) / returns.length;
  if (!(averageIntervalMs > 0)) return null;
  const deviation = sampleStdDevOf(returns);
  if (!(deviation > 1e-12)) return null;
  const periodsPerYear = (365.25 * 86_400_000) / averageIntervalMs;
  const sharpe = (meanOf(returns) / deviation) * Math.sqrt(periodsPerYear);
  const mean = meanOf(returns);
  const centered = returns.map((value) => value - mean);
  const second = meanOf(centered.map((value) => value * value));
  const third = meanOf(centered.map((value) => value * value * value));
  const fourth = meanOf(centered.map((value) => value * value * value * value));
  if (!(second > 1e-20)) return null;
  const skew = third / Math.pow(second, 1.5);
  const kurtosis = fourth / (second * second);
  const denominator = 1 - skew * sharpe + ((kurtosis - 1) / 4) * sharpe * sharpe;
  if (!(denominator > 1e-12) || !Number.isFinite(denominator)) return null;
  const statistic = sharpe * Math.sqrt(returns.length - 1) / Math.sqrt(denominator);
  return Number.isFinite(statistic) ? normalCdf(statistic) : null;
}

/** Discrete Kelly from closed paper trades; f = p - (1-p)/b, capped by kellyCap. */
function discreteKellyFraction(history: readonly PaperTradeOutcome[], cap: number): number | null {
  if (history.length < 20 || cap <= 0) return null;
  const outcomes = history.map((trade) => trade.pnlPctOnMargin / 100);
  if (!isFiniteSeries(outcomes)) return null;
  const wins = outcomes.filter((value) => value > 0);
  const losses = outcomes.filter((value) => value < 0);
  if (wins.length === 0) return 0;
  if (losses.length === 0) return clamp(cap, 0, 1);
  const winRate = wins.length / outcomes.length;
  const payoff = meanOf(wins) / -meanOf(losses);
  if (!(payoff > 0) || !Number.isFinite(payoff)) return null;
  const fraction = winRate - (1 - winRate) / payoff;
  return Number.isFinite(fraction) ? clamp(fraction, 0, cap) : null;
}

/** Vince optimal-f: deterministic grid maximising compound growth per trade. */
function optimalFFraction(history: readonly PaperTradeOutcome[], cap: number): number | null {
  if (history.length < 20 || cap <= 0) return null;
  const outcomes = history.map((trade) => trade.pnlPctOnMargin / 100);
  if (!isFiniteSeries(outcomes)) return null;
  const largestLoss = Math.max(...outcomes.map((value) => Math.max(0, -value)));
  if (!(largestLoss > 1e-12)) return null;
  let bestFraction = 0, bestGrowth = Number.NEGATIVE_INFINITY;
  for (let step = 1; step <= 100; step += 1) {
    const fraction = step / 100;
    let logGrowth = 0;
    for (const outcome of outcomes) {
      const multiple = 1 + (fraction * outcome) / largestLoss;
      if (!(multiple > 0)) {
        logGrowth = Number.NEGATIVE_INFINITY;
        break;
      }
      logGrowth += Math.log(multiple);
    }
    if (!Number.isFinite(logGrowth)) continue;
    const growth = logGrowth / outcomes.length;
    if (growth > bestGrowth) {
      bestGrowth = growth;
      bestFraction = fraction;
    }
  }
  return Number.isFinite(bestGrowth) ? clamp(Math.min(bestFraction, cap), 0, cap) : null;
}

const BATCH23_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'hierarchical_risk_parity_sizing', name: 'Hierarchical Risk Parity Weight',
    role: 'SIZING', weight: 0.9,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      const distances = returns ? hrpDistanceMatrix(returns) : null;
      const dendrogram = distances ? hrpDendrogram(distances) : null;
      const covariance = returns ? portfolioCovariance(returns) : null;
      const weights = dendrogram && covariance ? hrpWeightsForNode(dendrogram, covariance) : null;
      return weights ? clamp(weights[0] ?? 0, 0, 1) : null;
    },
  },
  {
    id: 'beta_adjusted_exposure_sizing', name: 'Beta-Adjusted Exposure Fraction',
    role: 'SIZING', weight: 0.7,
    evaluate: (ctx) => {
      const beta = ctx.features.hedgeBeta;
      if (!Number.isFinite(beta) || Math.abs(beta) < 0.05) return null;
      return clamp(1 / Math.abs(beta), 0, ctx.config.kellyCap);
    },
  },
  {
    id: 'discrete_kelly_sizing', name: 'Discrete Kelly Criterion (Paper Trades)',
    role: 'SIZING', weight: 0.8,
    evaluate: (ctx) => {
      const history = validPaperTradeHistory(ctx);
      return history ? discreteKellyFraction(history, ctx.config.kellyCap) : null;
    },
  },
  {
    id: 'optimal_f_sizing', name: 'Optimal f (Vince, Paper Trades)',
    role: 'SIZING', weight: 0.8,
    evaluate: (ctx) => {
      const history = validPaperTradeHistory(ctx);
      return history ? optimalFFraction(history, ctx.config.kellyCap) : null;
    },
  },
  {
    id: 'probabilistic_sharpe_ratio_risk_filter', name: 'Probabilistic Sharpe Ratio (Strategy EQ)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => probabilisticSharpe(ctx),
  },
];

export const BATCH23_FORMULA_IDS: readonly string[] = BATCH23_FORMULAS.map((formula) => formula.id);

export function registerBatch23Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH23_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}


/* Batch 24 — catalogue rows that already have a real input contract. */
interface EquitySeries {
  readonly returns: readonly number[];
  readonly equity: readonly number[];
  readonly timestamps: readonly number[];
}

function verifiedEquitySeries(ctx: FormulaContext): EquitySeries | null {
  const curve = ctx.equityCurve;
  if (!curve || curve.length < 31) return null;
  const equity: number[] = [];
  const timestamps: number[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const point of curve) {
    if (!Number.isFinite(point.timestamp) || point.timestamp <= previous ||
        !Number.isFinite(point.equity) || !(point.equity > 0)) return null;
    previous = point.timestamp;
    equity.push(point.equity);
    timestamps.push(point.timestamp);
  }
  const returns = logReturnsOf(equity);
  return returns.length >= 30 && isFiniteSeries(returns) ? { returns, equity, timestamps } : null;
}

function timeframeDurationMs(timeframe: TimeframeId): number | null {
  return timeframe === 'M5' ? 300_000 : timeframe === 'M15' ? 900_000
    : timeframe === 'M30' ? 1_800_000 : timeframe === 'H1' ? 3_600_000
      : timeframe === 'H4' ? 14_400_000 : timeframe === 'D1' ? 86_400_000 : null;
}

function lastIndexAtOrBefore(sorted: readonly number[], target: number): number {
  let low = 0, high = sorted.length - 1, result = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const value = sorted[middle];
    if (value === undefined) return -1;
    if (value <= target) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return result;
}

/** Active return = strategy log return minus timestamp-matched benchmark log return. */
function benchmarkAlignedActiveReturns(ctx: FormulaContext): number[] | null {
  const series = verifiedEquitySeries(ctx);
  const interval = timeframeDurationMs(ctx.timeframe);
  if (!series || interval === null) return null;
  const byTime = new Map<number, number>();
  for (const candle of ctx.benchmarkCandles) {
    if (!Number.isFinite(candle.openTime) || !Number.isFinite(candle.close) ||
        !(candle.close > 0) || byTime.has(candle.openTime)) return null;
    byTime.set(candle.openTime, candle.close);
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  const active: number[] = [];
  for (let i = 1; i < series.timestamps.length; i += 1) {
    const current = series.timestamps[i], previous = series.timestamps[i - 1];
    if (current === undefined || previous === undefined) return null;
    const nowIndex = lastIndexAtOrBefore(times, current);
    const previousIndex = lastIndexAtOrBefore(times, previous);
    if (nowIndex < 1 || previousIndex < 0 || nowIndex - previousIndex !== 1) return null;
    const nowTime = times[nowIndex], previousTime = times[previousIndex];
    const nowClose = byTime.get(nowTime ?? -1), previousClose = byTime.get(previousTime ?? -1);
    if (nowTime === undefined || previousTime === undefined ||
        nowClose === undefined || previousClose === undefined ||
        current - nowTime >= interval || previous - previousTime >= interval) return null;
    active.push((series.returns[i - 1] ?? 0) - Math.log(nowClose / previousClose));
  }
  return active.length >= 60 && isFiniteSeries(active) ? active : null;
}

/** Annualised equity statistics used by PSR-style diagnostics. */
function equitySharpeStatistics(ctx: FormulaContext): {
  readonly sharpe: number; readonly skew: number; readonly kurtosis: number; readonly count: number;
  readonly periodsPerYear: number;
} | null {
  const series = verifiedEquitySeries(ctx);
  const returns = series?.returns.slice(-250);
  if (!series || !returns || returns.length < 60) return null;
  const firstTime = series.timestamps[series.timestamps.length - returns.length - 1];
  const lastTime = lastOf(series.timestamps);
  if (firstTime === undefined || lastTime === undefined || !(lastTime > firstTime)) return null;
  const interval = (lastTime - firstTime) / returns.length;
  if (!(interval > 0)) return null;
  const deviation = sampleStdDevOf(returns);
  if (!(deviation > 1e-12)) return null;
  const periodsPerYear = (365.25 * 86_400_000) / interval;
  const sharpe = (meanOf(returns) / deviation) * Math.sqrt(periodsPerYear);
  const mean = meanOf(returns);
  const centered = returns.map((value) => value - mean);
  const second = meanOf(centered.map((value) => value * value));
  const third = meanOf(centered.map((value) => value * value * value));
  const fourth = meanOf(centered.map((value) => value * value * value * value));
  if (!(second > 1e-20)) return null;
  const skew = third / Math.pow(second, 1.5);
  const kurtosis = fourth / (second * second);
  return Number.isFinite(sharpe) && Number.isFinite(skew) && Number.isFinite(kurtosis)
    ? { sharpe, skew, kurtosis, count: returns.length, periodsPerYear } : null;
}

function adjustedSharpeCdf(
  stats: { readonly sharpe: number; readonly skew: number; readonly kurtosis: number; readonly count: number },
  targetSharpe: number,
): number | null {
  const denominator = 1 - stats.skew * stats.sharpe + ((stats.kurtosis - 1) / 4) * stats.sharpe * stats.sharpe;
  if (!(denominator > 1e-12) || !Number.isFinite(denominator)) return null;
  const statistic = (stats.sharpe - targetSharpe) * Math.sqrt(stats.count - 1) / Math.sqrt(denominator);
  return Number.isFinite(statistic) ? normalCdf(statistic) : null;
}

/** Deterministic symmetric Jacobi eigenvalues, descending; no external dependency. */
function symmetricEigenvalues(matrix: readonly (readonly number[])[]): number[] | null {
  const n = matrix.length;
  if (!(n >= 2 && n <= 10) || matrix.some((row) => row.length !== n || !isFiniteSeries(row))) return null;
  const work = matrix.map((row) => [...row]);
  for (let sweep = 0; sweep < 200; sweep += 1) {
    let p = -1, q = -1, largest = 0;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const magnitude = Math.abs(work[i]?.[j] ?? 0);
        if (magnitude > largest) {
          largest = magnitude;
          p = i;
          q = j;
        }
      }
    }
    if (largest < 1e-12) break;
    const app = work[p]?.[p], aqq = work[q]?.[q], apq = work[p]?.[q];
    if (app === undefined || aqq === undefined || apq === undefined || apq === 0) return null;
    const tau = (aqq - app) / (2 * apq);
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    for (let k = 0; k < n; k += 1) {
      if (k === p || k === q) continue;
      const akp = work[k]?.[p], akq = work[k]?.[q];
      if (akp === undefined || akq === undefined) return null;
      work[k]![p] = work[p]![k] = c * akp - s * akq;
      work[k]![q] = work[q]![k] = s * akp + c * akq;
    }
    work[p]![p] = app - t * apq;
    work[q]![q] = aqq + t * apq;
    work[p]![q] = work[q]![p] = 0;
  }
  const values = work.map((row, index) => row[index]).filter((value): value is number => value !== undefined);
  return values.length === n && isFiniteSeries(values) ? values.sort((a, b) => b - a) : null;
}

/** Ledoit–Wolf linear shrinkage toward a scaled identity target. */
function ledoitWolfIntensity(returns: readonly (readonly number[])[]): number | null {
  const covariance = portfolioCovariance(returns);
  if (!covariance) return null;
  const n = covariance.length;
  const samples = returns[0]?.length ?? 0;
  if (n < 2 || samples < 60) return null;
  const means = returns.map(meanOf);
  const target = (covariance.reduce((sum, row, index) => sum + (row[index] ?? 0), 0) / n);
  if (!Number.isFinite(target)) return null;
  let numerator = 0, denominator = 0;
  for (let i = 0; i < n; i += 1) {
    const diagonal = covariance[i]?.[i];
    if (diagonal === undefined) return null;
    denominator += (diagonal - target) ** 2;
  }
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const left = returns[i], right = returns[j], cell = covariance[i]?.[j];
      if (!left || !right || cell === undefined) return null;
      const products: number[] = [];
      for (let t = 0; t < samples; t += 1) {
        products.push((left[t] ?? 0) - (means[i] ?? 0) * ((right[t] ?? 0) - (means[j] ?? 0)));
      }
      numerator += sampleStdDevOf(products) ** 2;
      denominator += cell * cell;
    }
  }
  if (!(denominator > 1e-18) || !Number.isFinite(numerator)) return null;
  return clamp(numerator / denominator, 0, 1);
}

/** Marchenko–Pastur upper-edge clipping of sample covariance eigenvalues. */
function marchenkoPasturRetainedVariance(returns: readonly (readonly number[])[]): number | null {
  const covariance = portfolioCovariance(returns);
  const eigenvalues = covariance ? symmetricEigenvalues(covariance) : null;
  if (!covariance || !eigenvalues) return null;
  const n = covariance.length;
  const samples = returns[0]?.length ?? 0;
  if (n < 2 || samples <= n) return null;
  const trace = eigenvalues.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (!(trace > 1e-14)) return null;
  const sigma = trace / n;
  const upper = sigma * (1 + Math.sqrt(n / samples)) ** 2;
  const retained = eigenvalues.reduce((sum, value) => sum + Math.min(Math.max(0, value), upper), 0);
  return Number.isFinite(retained) ? clamp(retained / trace, 0, 1) : null;
}

/** Newey–West long-run variance ratio for Phillips–Perron adjustment. */
function neweyWestRatio(values: readonly number[], lags: number): number | null {
  if (values.length < 30 || !isFiniteSeries(values)) return null;
  const mean = meanOf(values);
  const centered = values.map((value) => value - mean);
  const gamma = (lag: number): number => {
    let sum = 0;
    for (let t = lag; t < centered.length; t += 1) sum += (centered[t] ?? 0) * (centered[t - lag] ?? 0);
    return sum / centered.length;
  };
  const zero = gamma(0);
  if (!(zero > 1e-18)) return null;
  let longRun = zero;
  for (let lag = 1; lag <= lags; lag += 1) {
    longRun += 2 * (1 - lag / (lags + 1)) * gamma(lag);
  }
  return longRun > 1e-18 && Number.isFinite(longRun) ? longRun / zero : null;
}

/** One-break Zivot–Andrews style unit-root diagnostic, returning the minimum t-statistic. */
function zivotAndrewsMinimumTStatistic(logPrices: readonly number[]): number | null {
  if (logPrices.length < 120 || !isFiniteSeries(logPrices)) return null;
  let minimum = Number.POSITIVE_INFINITY;
  const start = Math.floor(logPrices.length * 0.15);
  const end = Math.floor(logPrices.length * 0.85);
  for (let breakIndex = start; breakIndex <= end; breakIndex += 1) {
    const dependent: number[] = [], level: number[] = [], trend: number[] = [], constant: number[] = [];
    for (let t = 1; t < logPrices.length; t += 1) {
      const current = logPrices[t], previous = logPrices[t - 1];
      if (current === undefined || previous === undefined) return null;
      dependent.push(current - previous);
      level.push(previous);
      trend.push(t >= breakIndex ? t - breakIndex : 0);
      constant.push(1);
    }
    const sse = smallRegressionSse(dependent, [constant, trend, level]);
    if (sse === null || !(sse > 1e-18)) continue;
    const degrees = dependent.length - 4;
    if (!(degrees > 0)) continue;
    // Deterministic 2x2 inversion of the normal equations after residualising level against [1, trend].
    const levelOnConstant = linearRegressionOf(trend, level);
    if (!levelOnConstant) continue;
    let residualSumSquares = 0;
    for (let i = 0; i < level.length; i += 1) {
      const l = level[i], tr = trend[i], d = dependent[i];
      if (l === undefined || tr === undefined || d === undefined) return null;
      const residualLevel = l - (levelOnConstant.intercept + levelOnConstant.slope * tr);
      residualSumSquares += residualLevel * residualLevel;
    }
    if (!(residualSumSquares > 1e-14)) continue;
    let cross = 0;
    for (let i = 0; i < level.length; i += 1) {
      const l = level[i], tr = trend[i], d = dependent[i];
      if (l === undefined || tr === undefined || d === undefined) return null;
      cross += (l - (levelOnConstant.intercept + levelOnConstant.slope * tr)) * d;
    }
    const slope = cross / residualSumSquares;
    let residualDependent = 0;
    for (let i = 0; i < dependent.length; i += 1) {
      const l = level[i], tr = trend[i], d = dependent[i];
      if (l === undefined || tr === undefined || d === undefined) return null;
      const fitted = slope * (l - (levelOnConstant.intercept + levelOnConstant.slope * tr));
      residualDependent += (d - fitted) ** 2;
    }
    const standardError = Math.sqrt((residualDependent / degrees) / residualSumSquares);
    if (standardError > 0 && Number.isFinite(standardError)) {
      minimum = Math.min(minimum, slope / standardError);
    }
  }
  return Number.isFinite(minimum) ? minimum : null;
}

/** Symmetric dynamic-time-warping distance on two finite return series. */
function dtwDistance(left: readonly number[], right: readonly number[]): number | null {
  const n = left.length, m = right.length;
  if (n < 60 || m < 60 || !isFiniteSeries(left) || !isFiniteSeries(right)) return null;
  const previous = new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY);
  const current = new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY);
  previous[0] = 0;
  for (let i = 1; i <= n; i += 1) {
    current[0] = Number.POSITIVE_INFINITY;
    for (let j = 1; j <= m; j += 1) {
      const cost = Math.abs((left[i - 1] ?? 0) - (right[j - 1] ?? 0));
      current[j] = cost + Math.min(previous[j] ?? Number.POSITIVE_INFINITY,
        current[j - 1] ?? Number.POSITIVE_INFINITY, previous[j - 1] ?? Number.POSITIVE_INFINITY);
    }
    for (let j = 0; j <= m; j += 1) previous[j] = current[j] ?? Number.POSITIVE_INFINITY;
  }
  const distance = previous[m];
  return distance !== undefined && Number.isFinite(distance) ? distance / n : null;
}

const BATCH24_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'information_ratio_risk_filter', name: 'Information Ratio (Strategy EQ vs Benchmark)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const active = benchmarkAlignedActiveReturns(ctx);
      if (!active) return null;
      const deviation = sampleStdDevOf(active);
      if (!(deviation > 1e-12)) return null;
      const interval = timeframeDurationMs(ctx.timeframe);
      const annualised = interval === null ? null
        : (meanOf(active) / deviation) * Math.sqrt((365.25 * 86_400_000) / interval);
      return annualised !== null && Number.isFinite(annualised)
        ? clamp(0.5 + 0.5 * Math.tanh(annualised / 3), 0, 1) : null;
    },
  },
  {
    id: 'deflated_sharpe_ratio_risk_filter', name: 'Deflated Sharpe Ratio (Trial-Adjusted)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const stats = equitySharpeStatistics(ctx);
      if (!stats) return null;
      const trials = Math.max(1, Math.floor(ctx.config.backtestTrialCount));
      const expectedMaxBar = Math.sqrt((2 * Math.log(trials)) / stats.count);
      const target = expectedMaxBar * Math.sqrt(stats.periodsPerYear);
      return adjustedSharpeCdf(stats, target);
    },
  },
  {
    id: 'fixed_fractional_sizing', name: 'Fixed Fractional Sizing (Strategy EQ)',
    role: 'SIZING', weight: 0.7,
    evaluate: (ctx) => {
      if (!verifiedEquitySeries(ctx)) return null;
      const series = ohlcvSeries(ctx);
      const close = series ? lastOf(series.closes) : undefined;
      if (!series || close === undefined || !(close > 0) ||
          !(ctx.features.atr > 0) || !(ctx.config.atrMultiplier > 0) ||
          !(ctx.config.riskBudgetFraction > 0)) return null;
      const stopFraction = (ctx.features.atr * ctx.config.atrMultiplier) / close;
      return stopFraction > 0
        ? clamp(ctx.config.riskBudgetFraction / stopFraction, 0, ctx.config.kellyCap) : null;
    },
  },
  {
    id: 'fixed_ratio_sizing', name: 'Fixed Ratio Sizing (Ryan Jones, Strategy EQ)',
    role: 'SIZING', weight: 0.7,
    evaluate: (ctx) => {
      const series = verifiedEquitySeries(ctx);
      if (!series) return null;
      const initial = series.equity[0], current = lastOf(series.equity);
      if (initial === undefined || current === undefined || !(initial > 0)) return null;
      const delta = initial * ctx.config.fixedRatioDeltaFraction;
      if (!(delta > 1e-12)) return null;
      const units = Math.max(0, Math.floor((current - initial) / delta));
      return clamp((1 + units) * ctx.config.riskBudgetFraction, 0, ctx.config.kellyCap);
    },
  },
  {
    id: 'cppi_sizing', name: 'Constant Proportion Portfolio Insurance Fraction',
    role: 'SIZING', weight: 0.7,
    evaluate: (ctx) => {
      const series = verifiedEquitySeries(ctx);
      if (!series) return null;
      const initial = series.equity[0], current = lastOf(series.equity);
      if (initial === undefined || current === undefined || !(initial > 0) || !(current > 0)) return null;
      const floor = initial * ctx.config.cppiFloorFraction;
      if (!(floor > 0) || !(ctx.config.cppiMultiplier > 0)) return null;
      const cushion = Math.max(0, current - floor);
      return clamp(Math.min(1, (ctx.config.cppiMultiplier * cushion) / current), 0, ctx.config.kellyCap);
    },
  },
  {
    id: 'anchored_vwap_signal', name: 'Anchored VWAP Deviation (OHLCV)',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series) return null;
      const closes = series.closes.slice(-120), volumes = series.volumes.slice(-120);
      if (closes.length < 20) return null;
      let notional = 0, totalVolume = 0;
      for (let i = 0; i < closes.length; i += 1) {
        const price = closes[i], volume = volumes[i];
        if (price === undefined || volume === undefined) return null;
        notional += price * volume;
        totalVolume += volume;
      }
      const last = lastOf(closes);
      if (last === undefined || !(totalVolume > 0)) return null;
      const vwap = notional / totalVolume;
      return vwap > 0 && Number.isFinite(vwap) ? clamp(Math.tanh((last - vwap) / vwap), -1, 1) : null;
    },
  },
  {
    id: 'twap_execution_fraction_sizing', name: 'TWAP Slice Fraction (OHLCV)',
    role: 'SIZING', weight: 0.6,
    evaluate: (ctx) => {
      const series = ohlcvSeries(ctx);
      if (!series || series.closes.length < 20) return null;
      const slices = Math.floor(ctx.config.twapSlices);
      if (!(slices >= 1)) return null;
      return clamp(1 / slices, 0, ctx.config.kellyCap);
    },
  },
  {
    id: 'ledoit_wolf_shrinkage_risk_filter', name: 'Ledoit–Wolf Shrinkage Intensity (Multi-Asset)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      return returns ? ledoitWolfIntensity(returns) : null;
    },
  },
  {
    id: 'marchenko_pastur_denoising_risk_filter', name: 'Marchenko–Pastur Denoising (Multi-Asset)',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const returns = alignedPortfolioReturns(ctx);
      return returns ? marchenkoPasturRetainedVariance(returns) : null;
    },
  },
  {
    id: 'phillips_perron_risk_filter', name: 'Phillips–Perron Unit-Root Diagnostic',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const logPrices = ctx.features.closes.slice(-250).map((value) => Math.log(value));
      const statistic = augmentedAdfTStatistic(logPrices);
      const residuals: number[] = [];
      for (let i = 1; i < logPrices.length; i += 1) {
        const current = logPrices[i], previous = logPrices[i - 1];
        if (current === undefined || previous === undefined) return null;
        residuals.push(current - previous);
      }
      const fitted = linearRegressionOf(logPrices.slice(0, -1), residuals);
      if (!fitted || statistic === null) return null;
      const residualErrors = residuals.map((value, index) => {
        const level = logPrices[index];
        return level === undefined ? Number.NaN : value - (fitted.intercept + fitted.slope * level);
      });
      const ratio = neweyWestRatio(residualErrors, 4);
      if (ratio === null || ratio <= 0) return null;
      const adjusted = statistic / Math.sqrt(ratio);
      return Number.isFinite(adjusted) ? clamp(1 / (1 + Math.exp(adjusted + 2.86)), 0, 1) : null;
    },
  },
  {
    id: 'zivot_andrews_risk_filter', name: 'Zivot–Andrews Unit Root with One Break',
    role: 'RISK_FILTER', weight: 0.8,
    evaluate: (ctx) => {
      const statistic = zivotAndrewsMinimumTStatistic(ctx.features.closes.slice(-250).map((value) => Math.log(value)));
      return statistic === null ? null : clamp(1 / (1 + Math.exp(statistic + 4.8)), 0, 1);
    },
  },
  {
    id: 'dynamic_time_warping_signal', name: 'Dynamic Time Warping Pair Similarity',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => {
      const own = ctx.features.logReturns.slice(-60);
      const peer = Object.entries(ctx.peerCandles).filter(([symbol]) => symbol !== ctx.symbol)
        .sort(([a], [b]) => a.localeCompare(b))[0]?.[1];
      if (!peer) return null;
      const closes = peer.map((candle) => candle.close).filter((value) => Number.isFinite(value) && value > 0);
      const series = logReturnsOf(closes).slice(-60);
      const distance = dtwDistance(own, series);
      return distance === null ? null : clamp(1 - distance, -1, 1);
    },
  },
];

export const BATCH24_FORMULA_IDS: readonly string[] = BATCH24_FORMULAS.map((formula) => formula.id);

export function registerBatch24Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH24_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}


/* Batch 25 — explicitly flagged simulation models over observed RET/OHLCV only. */
type SimulationScheme = 'gbm_exact' | 'euler_maruyama' | 'milstein' | 'antithetic' | 'sobol';

function seededNormals(seed: number, count: number): number[] | null {
  if (!(Number.isFinite(seed)) || !(count > 0) || count % 2 !== 0) return null;
  let state = seed >>> 0;
  const values: number[] = [];
  for (let i = 0; i < count; i += 2) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const first = Math.max(Number.MIN_VALUE, state / 4_294_967_296);
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const second = state / 4_294_967_296;
    const radius = Math.sqrt(-2 * Math.log(first));
    const angle = 2 * Math.PI * second;
    values.push(radius * Math.cos(angle), radius * Math.sin(angle));
  }
  return isFiniteSeries(values) ? values : null;
}

function vanDerCorput(index: number, base: number): number {
  let value = 0, denominator = 1, remainder = index;
  while (remainder > 0) {
    denominator *= base;
    value += (remainder % base) / denominator;
    remainder = Math.floor(remainder / base);
  }
  return value;
}

function sobolNormals(count: number): number[] | null {
  if (count <= 0 || count % 2 !== 0) return null;
  const values: number[] = [];
  for (let i = 1; i <= count / 2; i += 1) {
    const first = Math.max(Number.MIN_VALUE, vanDerCorput(i, 2));
    const second = vanDerCorput(i, 3);
    const radius = Math.sqrt(-2 * Math.log(first));
    const angle = 2 * Math.PI * second;
    values.push(radius * Math.cos(angle), radius * Math.sin(angle));
  }
  return isFiniteSeries(values) ? values : null;
}

function simulationParameters(ctx: FormulaContext): {
  readonly drift: number; readonly sigma: number; readonly steps: number;
  readonly paths: number; readonly seed: number; readonly dt: number;
} | null {
  const returns = ctx.features.logReturns.slice(-250);
  if (returns.length < 60 || !isFiniteSeries(returns)) return null;
  const drift = meanOf(returns);
  const sigma = sampleStdDevOf(returns);
  const steps = Math.max(2, Math.floor(ctx.config.monteCarloSteps));
  const boundedPaths = Math.max(4, Math.min(256, Math.floor(ctx.config.monteCarloPaths)));
  // Antithetic pairs and Sobol normals require an even path count.
  const paths = boundedPaths % 2 === 0 ? boundedPaths : boundedPaths - 1;
  if (!(sigma > 1e-12) || !Number.isFinite(drift)) return null;
  return { drift, sigma, steps, paths, seed: ctx.config.seed >>> 0, dt: 1 };
}

/** Seeded, deterministic simulated log-return paths starting at zero. */
function simulateLogReturnPaths(
  params: NonNullable<ReturnType<typeof simulationParameters>>,
  scheme: SimulationScheme,
): number[][] | null {
  const normals = scheme === 'sobol'
    ? sobolNormals(params.paths)
    : seededNormals(params.seed ^ 0x5f3759df, params.paths);
  if (!normals || normals.length !== params.paths) return null;
  const paths: number[][] = [];
  const driftPerStep = params.drift - 0.5 * params.sigma * params.sigma;
  for (let path = 0; path < params.paths; path += 1) {
    const series = [0];
    let level = 0;
    for (let step = 0; step < params.steps; step += 1) {
      const index = scheme === 'antithetic'
        ? (Math.floor(path / 2) * params.steps + step) % normals.length
        : (path * params.steps + step) % normals.length;
      let shock = normals[index] ?? Number.NaN;
      if (scheme === 'antithetic' && path % 2 === 1) shock = -shock;
      if (!Number.isFinite(shock)) return null;
      level += driftPerStep * params.dt + params.sigma * Math.sqrt(params.dt) * shock;
      if (scheme === 'milstein') {
        level += 0.5 * params.sigma * params.sigma * params.dt * (shock * shock - 1);
      }
      series.push(level);
    }
    if (!isFiniteSeries(series)) return null;
    paths.push(series);
  }
  return paths;
}

function simulateTerminalLogReturns(
  params: NonNullable<ReturnType<typeof simulationParameters>>,
  scheme: SimulationScheme,
): number[] | null {
  const paths = simulateLogReturnPaths(params, scheme);
  if (!paths) return null;
  const results = paths.map((path) => lastOf(path)).filter((value): value is number => value !== undefined);
  return results.length === params.paths && isFiniteSeries(results) ? results : null;
}

function simulatedDirectionScore(
  ctx: FormulaContext,
  scheme: SimulationScheme,
): number | null {
  const params = simulationParameters(ctx);
  const paths = params ? simulateTerminalLogReturns(params, scheme) : null;
  if (!params || !paths) return null;
  const expected = meanOf(paths);
  const scale = params.sigma * Math.sqrt(params.steps);
  return scale > 1e-12 && Number.isFinite(expected) ? clamp(Math.tanh(expected / scale), -1, 1) : null;
}

/** Barrier safety from the full simulated path, not only its terminal value. */
function simulatedTouchSafety(
  ctx: FormulaContext,
  scheme: SimulationScheme,
): number | null {
  const params = simulationParameters(ctx);
  const paths = params ? simulateLogReturnPaths(params, scheme) : null;
  if (!params || !paths) return null;
  const up = Math.log(1 + Math.max(0, ctx.config.takeProfitPct));
  const down = Math.log(Math.max(0.01, 1 - Math.max(0, ctx.config.stopLossPct)));
  if (!(up > 0) || !(down < 0)) return null;
  let touched = 0;
  for (const path of paths) {
    if (path.slice(1).some((level) => level >= up || level <= down)) touched += 1;
  }
  return clamp(1 - touched / paths.length, 0, 1);
}

const BATCH25_FORMULAS: readonly BatchFormula[] = [
  {
    id: 'gbm_process_signal', name: 'Geometric Brownian Motion Process (Simulated)',
    role: 'SIGNAL', weight: 0.6,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => simulatedDirectionScore(ctx, 'gbm_exact'),
  },
  {
    id: 'ornstein_uhlenbeck_process_signal', name: 'Ornstein-Uhlenbeck Process (Simulated Pair Spread)',
    role: 'SIGNAL', weight: 0.6,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => {
      const residuals = pairResiduals(ctx)?.slice(-250);
      if (!residuals || residuals.length < 60 || !isFiniteSeries(residuals)) return null;
      const current = lastOf(residuals);
      const previous = residuals.slice(0, -1);
      const regression = linearRegressionOf(previous, residuals.slice(1));
      if (!regression || !(regression.slope > 0 && regression.slope < 1)) return null;
      const equilibrium = regression.intercept / (1 - regression.slope);
      const deviation = current === undefined ? Number.NaN : current - equilibrium;
      return Number.isFinite(deviation) ? clamp(-Math.tanh(deviation / sampleStdDevOf(residuals)), -1, 1) : null;
    },
  },
  {
    id: 'euler_maruyama_signal', name: 'Euler-Maruyama Discretisation (Simulated)',
    role: 'SIGNAL', weight: 0.6,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => simulatedDirectionScore(ctx, 'euler_maruyama'),
  },
  {
    id: 'milstein_scheme_signal', name: 'Milstein Scheme (Simulated)',
    role: 'SIGNAL', weight: 0.6,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => simulatedDirectionScore(ctx, 'milstein'),
  },
  {
    id: 'monte_carlo_path_simulation_risk_filter', name: 'Monte Carlo Path Simulation (Simulated)',
    role: 'RISK_FILTER', weight: 0.7,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => simulatedTouchSafety(ctx, 'gbm_exact'),
  },
  {
    id: 'antithetic_variates_risk_filter', name: 'Antithetic Variates Monte Carlo (Simulated)',
    role: 'RISK_FILTER', weight: 0.7,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => simulatedTouchSafety(ctx, 'antithetic'),
  },
  {
    id: 'quasi_monte_carlo_sobol_risk_filter', name: 'Quasi-Monte Carlo Sobol (Simulated)',
    role: 'RISK_FILTER', weight: 0.7,
    source: 'proxy_ohlcv', isSimulated: true,
    evaluate: (ctx) => simulatedTouchSafety(ctx, 'sobol'),
  },
];

export const BATCH25_FORMULA_IDS: readonly string[] = BATCH25_FORMULAS.map((formula) => formula.id);

export function registerBatch25Formulas(engine: QuantFormulaEngine): void {
  for (const formula of BATCH25_FORMULAS) {
    engine.registerFormula({
      id: formula.id,
      name: formula.name,
      category: 'simulation_greeks_risk',
      role: formula.role,
      weight: formula.weight,
      evaluate: formula.evaluate,
      source: formula.source ?? 'market',
      isSimulated: formula.isSimulated === true,
    });
  }
}


export function createDefaultEngine(config: Partial<EngineConfig> = {}): QuantFormulaEngine {
  return new QuantFormulaEngine(config, true);
}
