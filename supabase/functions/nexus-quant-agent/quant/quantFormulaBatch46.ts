import type { Candle, FormulaContext, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

/**
 * Batch46 — DTW-aligned relative-value pair signal.
 * The signal fades the target asset's terminal normalized log-price residual
 * against one exact timestamp-aligned peer. DTW path similarity dampens weak
 * matches. This is a research pair signal, not a standalone one-leg order.
 */
const MIN_CANDLES = 80;
const MAX_CANDLES = 250;
const TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

function finiteSeries(values: readonly number[]): boolean {
  return values.length > 0 && values.every(Number.isFinite);
}

function mean(values: readonly number[]): number {
  return values.length > 0
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;
}

function closedCandleMap(
  candles: readonly Candle[],
  interval: number,
  now: number,
): Map<number, number> | null {
  const values = new Map<number, number>();
  const seen = new Set<number>();
  for (const candle of candles) {
    if (!Number.isSafeInteger(candle.openTime) || !Number.isFinite(candle.close)
      || !(candle.close > 0) || candle.openTime > now || seen.has(candle.openTime)) return null;
    seen.add(candle.openTime);
    // Ignore the current incomplete candle; never mix partial bars into the path.
    if (candle.openTime + interval > now) continue;
    values.set(candle.openTime, candle.close);
  }
  return values;
}

function alignedPairLogPrices(ctx: FormulaContext): [number[], number[]] | null {
  const interval = TIMEFRAME_MS[ctx.timeframe];
  if (!Number.isFinite(interval) || !Number.isFinite(ctx.now)) return null;

  let peerSymbol = '';
  let peerCandles: readonly Candle[] = [];
  if (ctx.config.benchmarkSymbol !== ctx.symbol && ctx.benchmarkCandles.length > 0) {
    peerSymbol = ctx.config.benchmarkSymbol;
    peerCandles = ctx.benchmarkCandles;
  } else {
    const peer = Object.entries(ctx.peerCandles)
      .filter(([symbol, candles]) => symbol !== ctx.symbol && candles.length > 0)
      .sort(([a], [b]) => a.localeCompare(b))[0];
    if (peer) {
      [peerSymbol, peerCandles] = peer;
    }
  }
  if (!peerSymbol || peerCandles.length === 0) return null;

  const targetMap = closedCandleMap(ctx.candles, interval, ctx.now);
  const peerMap = closedCandleMap(peerCandles, interval, ctx.now);
  if (!targetMap || !peerMap) return null;
  const commonTimes = [...targetMap.keys()]
    .filter((timestamp) => peerMap.has(timestamp))
    .sort((a, b) => a - b)
    .slice(-MAX_CANDLES);
  if (commonTimes.length < MIN_CANDLES) return null;
  for (let index = 1; index < commonTimes.length; index += 1) {
    if (commonTimes[index]! - commonTimes[index - 1]! !== interval) return null;
  }

  const target: number[] = [];
  const peer: number[] = [];
  for (const timestamp of commonTimes) {
    const left = targetMap.get(timestamp);
    const right = peerMap.get(timestamp);
    if (left === undefined || right === undefined || !(left > 0) || !(right > 0)) return null;
    target.push(Math.log(left));
    peer.push(Math.log(right));
  }
  if (!finiteSeries(target) || !finiteSeries(peer)) return null;
  return [target, peer];
}

function zNormalize(values: readonly number[]): number[] | null {
  const average = mean(values);
  const variance = mean(values.map((value) => (value - average) ** 2));
  if (!(variance > 1e-12) || !Number.isFinite(variance)) return null;
  const deviation = Math.sqrt(variance);
  const normalized = values.map((value) => (value - average) / deviation);
  return finiteSeries(normalized) ? normalized : null;
}

/**
 * Sakoe-Chiba constrained DTW. Returns a bounded relative-value signal:
 * positive means target underperformed its peer; negative means outperformed.
 */
function dtwAlignedSignal(left: readonly number[], right: readonly number[]): number | null {
  const n = left.length;
  const m = right.length;
  if (n < MIN_CANDLES || m < MIN_CANDLES || n !== m || !finiteSeries(left) || !finiteSeries(right)) return null;

  const width = m + 1;
  const cells = (n + 1) * width;
  const costs = new Float64Array(cells);
  costs.fill(Number.POSITIVE_INFINITY);
  const predecessor = new Uint8Array(cells);
  predecessor.fill(255);
  costs[0] = 0;
  const band = Math.max(3, Math.floor(Math.max(n, m) * 0.1));

  for (let i = 1; i <= n; i += 1) {
    const start = Math.max(1, i - band);
    const end = Math.min(m, i + band);
    for (let j = start; j <= end; j += 1) {
      const index = i * width + j;
      let best = costs[(i - 1) * width + j - 1]!;
      let direction = 0; // diagonal
      const up = costs[(i - 1) * width + j]!;
      if (up < best) {
        best = up;
        direction = 1;
      }
      const across = costs[i * width + j - 1]!;
      if (across < best) {
        best = across;
        direction = 2;
      }
      if (!Number.isFinite(best)) continue;
      const difference = left[i - 1]! - right[j - 1]!;
      costs[index] = best + difference * difference;
      predecessor[index] = direction;
    }
  }

  const totalCost = costs[n * width + m]!;
  if (!Number.isFinite(totalCost)) return null;
  const reversedResiduals: number[] = [];
  let i = n;
  let j = m;
  let steps = 0;
  while (i > 0 && j > 0 && steps <= n + m) {
    reversedResiduals.push(left[i - 1]! - right[j - 1]!);
    const direction = predecessor[i * width + j]!;
    if (direction === 0) {
      i -= 1;
      j -= 1;
    } else if (direction === 1) {
      i -= 1;
    } else if (direction === 2) {
      j -= 1;
    } else {
      return null;
    }
    steps += 1;
  }
  if (i !== 0 || j !== 0 || reversedResiduals.length < 50) return null;
  const residuals = reversedResiduals.reverse();

  // Keep the terminal 10% out of the baseline so a fresh divergence is measured
  // against the established aligned spread rather than diluting its own z-score.
  const terminalWindow = Math.max(5, Math.floor(residuals.length * 0.1));
  const baseline = residuals.slice(0, residuals.length - terminalWindow);
  if (baseline.length < 40) return null;
  const baselineMean = mean(baseline);
  const baselineVariance = mean(baseline.map((value) => (value - baselineMean) ** 2));
  if (!(baselineVariance > 1e-8) || !Number.isFinite(baselineVariance)) return null;

  const terminalResidual = residuals[residuals.length - 1]!;
  const zScore = (terminalResidual - baselineMean) / Math.sqrt(baselineVariance);
  const distance = Math.sqrt(totalCost / residuals.length);
  if (!Number.isFinite(zScore) || !Number.isFinite(distance)) return null;
  const similarity = Math.exp(-distance);
  const signal = -Math.tanh(zScore / 2) * similarity;
  return Number.isFinite(signal) ? Math.max(-1, Math.min(1, signal)) : null;
}

export function dynamicTimeWarpingPairSignal(ctx: FormulaContext): number | null {
  const pair = alignedPairLogPrices(ctx);
  if (!pair) return null;
  const left = zNormalize(pair[0]);
  const right = zNormalize(pair[1]);
  if (!left || !right) return null;
  return dtwAlignedSignal(left, right);
}

export const BATCH46_FORMULA_IDS: readonly string[] = ['dynamic_time_warping_pair_signal'];

export function registerBatch46Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: BATCH46_FORMULA_IDS[0]!,
    name: 'Dynamic Time Warping Relative-Value Pair Signal',
    category: 'mean_reversion_statarb',
    role: 'SIGNAL',
    weight: 0.7,
    evaluate: dynamicTimeWarpingPairSignal,
  });
}
