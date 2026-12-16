import type { Candle, FormulaCategory, FormulaContext, FormulaRole, QuantFormulaEngine, TimeframeId } from './quantEngine.ts';

/**
 * Batch47 — three distinct, fail-closed evaluators supported by the existing
 * market contract. No new provider, credential, option chain or execution path.
 *
 *  1. kalman_filter_dynamic_hedge_ratio_sizing (SIZING, PAIR)
 *  2. distance_method_pair_selection_signal (SIGNAL, PAIR)
 *  3. square_root_impact_law_sizing (SIZING, TRADES)
 *
 * All outputs are bounded research diagnostics; they are not orders, capital
 * allocations, profit claims or predictive-edge evidence.
 */
const MIN_BARS = 100;
const MAX_BARS = 250;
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

type Series = readonly number[];

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function mean(values: Series): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : Number.NaN;
}

function variance(values: Series): number {
  if (values.length < 2) return Number.NaN;
  const average = mean(values);
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

/** Closed, exactly spaced, ascending candles only. */
function closedCloses(candles: readonly Candle[], interval: number, now: number): Series | null {
  if (!Array.isArray(candles) || candles.length < MIN_BARS) return null;
  const out: number[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const candle of candles) {
    if (!Number.isSafeInteger(candle.openTime) || candle.openTime <= previous
      || candle.openTime > now || !finite(candle.close) || !(candle.close > 0)) return null;
    // The live/unclosed bar is never used as a signal input.
    if (candle.openTime + interval > now) {
      previous = candle.openTime;
      continue;
    }
    if (previous > Number.NEGATIVE_INFINITY && candle.openTime - previous !== interval) return null;
    out.push(Math.log(candle.close));
    previous = candle.openTime;
  }
  if (out.length < MIN_BARS || out.length > MAX_BARS) return null;
  return out;
}

function alignedPeer(ctx: FormulaContext, interval: number, now: number): Series | null {
  const target = closedCloses(ctx.candles, interval, now);
  if (!target) return null;
  let peerSource: readonly Candle[] | null = null;
  const benchmark = ctx.config.benchmarkSymbol;
  if (benchmark && benchmark !== ctx.symbol && ctx.benchmarkCandles.length >= MIN_BARS) {
    peerSource = ctx.benchmarkCandles;
  } else {
    const candidate = Object.entries(ctx.peerCandles)
      .filter(([symbol, candles]) => symbol !== ctx.symbol && candles.length >= MIN_BARS)
      .sort(([a], [b]) => a.localeCompare(b))[0];
    peerSource = candidate?.[1] ?? null;
  }
  const peer = peerSource ? closedCloses(peerSource, interval, now) : null;
  if (!peer || peer.length !== target.length) return null;
  return target.map((value, index) => value - peer[index]!);
}

function returns(logs: Series): Series | null {
  const out: number[] = [];
  for (let i = 1; i < logs.length; i += 1) out.push(logs[i]! - logs[i - 1]!);
  return out.length >= MIN_BARS - 1 && out.every(finite) ? out : null;
}

/** Time-varying beta from a scalar Kalman filter on aligned return pairs. */
function kalmanHedgeRatio(ctx: FormulaContext, interval: number, now: number): number | null {
  const spread = alignedPeer(ctx, interval, now);
  if (!spread) return null;
  const target = closedCloses(ctx.candles, interval, now);
  if (!target) return null;
  const targetReturns = returns(target);
  if (!targetReturns) return null;
  // alignedPeer already validated the same timestamps; peer returns are the
  // difference between the log spread and the target log series.
  const peerLogs: number[] = [];
  for (let i = 0; i < target.length; i += 1) peerLogs.push(target[i]! - spread[i]!);
  const peerReturns = returns(peerLogs);
  if (!peerReturns || peerReturns.length !== targetReturns.length) return null;
  const varianceY = variance(targetReturns);
  const varianceX = variance(peerReturns);
  if (!finite(varianceY) || !(varianceY > EPSILON)) return null;
  if (!finite(varianceX) || !(varianceX > EPSILON)) return null;

  let beta = 0;
  let covariance = 1;
  const processNoise = 1e-6;
  for (let i = 0; i < targetReturns.length; i += 1) {
    const x = peerReturns[i]!;
    const y = targetReturns[i]!;
    const predicted = covariance + processNoise;
    const gain = (predicted * x) / (varianceX + predicted * x * x);
    if (!finite(gain)) return null;
    beta += gain * (y - beta * x);
    covariance = (1 - gain * x) * predicted;
    if (!finite(beta) || !finite(covariance) || covariance < 0) return null;
  }
  // Bounded absolute hedge share; never a directional alpha or a trade size.
  return clamp(Math.abs(beta) / (Math.abs(beta) + 1), 0, 1);
}

/**
 * Distance method (sum of squared deviations) over z-normalized cumulative
 * return paths. The nearest peer must be clearly separated from the runner-up.
 */
function distanceMethodSignal(ctx: FormulaContext, interval: number, now: number): number | null {
  const targetLogs = closedCloses(ctx.candles, interval, now);
  const target = targetLogs ? returns(targetLogs) : null;
  if (!targetLogs || !target) return null;
  const targetMean = mean(target);
  const targetVariance = variance(target);
  if (!finite(targetVariance) || !(targetVariance > EPSILON)) return null;
  const targetDeviation = targetVariance ** 0.5;

  const candidates: Array<{ symbol: string; ssd: number; series: Series }> = [];
  for (const [symbol, candles] of Object.entries(ctx.peerCandles)) {
    if (symbol === ctx.symbol || candles.length < MIN_BARS) continue;
    const logs = closedCloses(candles, interval, now);
    const peer = logs ? returns(logs) : null;
    if (!logs || !peer || peer.length !== target.length) continue;
    const peerVariance = variance(peer);
    if (!finite(peerVariance) || !(peerVariance > EPSILON)) continue;
    const peerDeviation = peerVariance ** 0.5;
    let cumulative = 0;
    let ssd = 0;
    const series: number[] = [];
    for (let i = 0; i < target.length; i += 1) {
      cumulative += (target[i]! - targetMean) / targetDeviation
        - (peer[i]! - mean(peer)) / peerDeviation;
      series.push(cumulative);
      ssd += cumulative * cumulative;
    }
    if (finite(ssd)) candidates.push({ symbol, ssd, series });
  }
  if (candidates.length < 2) return null;
  candidates.sort((a, b) => a.ssd - b.ssd || a.symbol.localeCompare(b.symbol));
  const nearest = candidates[0]!;
  const runnerUp = candidates[1]!;
  // Ambiguous nearest-neighbour selection must fail closed.
  if (!(nearest.ssd < 0.8 * runnerUp.ssd)) return null;
  const values = nearest.series;
  const cutoff = Math.max(40, Math.floor(values.length * 0.8));
  const baseline = values.slice(0, cutoff);
  const baselineVariance = variance(baseline);
  if (!finite(baselineVariance) || !(baselineVariance > EPSILON)) return null;
  const z = (values[values.length - 1]! - mean(baseline)) / baselineVariance ** 0.5;
  return finite(z) ? clamp(-Math.tanh(z / 2), -1, 1) : null;
}

/** Square-root market impact from timestamped trades and closed-candle ADV. */
function squareRootImpactSizing(ctx: FormulaContext, interval: number, now: number): number | null {
  const logs = closedCloses(ctx.candles, interval, now);
  const rets = logs ? returns(logs) : null;
  if (!logs || !rets) return null;
  const window = Math.min(rets.length, 60);
  const sigma = variance(rets.slice(-window));
  if (!finite(sigma) || !(sigma > 0)) return null;
  if (!Array.isArray(ctx.candles) || ctx.candles.length < window + 1) return null;
  const advWindow = ctx.candles.slice(-(window + 1), -1);
  let advQuote = 0;
  for (const candle of advWindow) {
    if (!finite(candle.volume) || !(candle.volume > 0) || !finite(candle.close) || !(candle.close > 0)) return null;
    advQuote += candle.volume * candle.close;
  }
  advQuote /= advWindow.length;
  if (!finite(advQuote) || !(advQuote > 0)) return null;

  const trades = ctx.trades;
  if (!Array.isArray(trades) || trades.length < 20) return null;
  const horizon = interval * 12;
  let tradeQuote = 0;
  let previousId = Number.NEGATIVE_INFINITY;
  let latestTimestamp = 0;
  for (const trade of trades) {
    if (!Number.isSafeInteger(trade.id) || trade.id <= previousId
      || !Number.isSafeInteger(trade.timestamp) || trade.timestamp > now
      || !finite(trade.price) || !(trade.price > 0)
      || !finite(trade.quantity) || !(trade.quantity > 0)) return null;
    previousId = trade.id;
    latestTimestamp = Math.max(latestTimestamp, trade.timestamp);
    if (trade.timestamp >= now - horizon) tradeQuote += trade.price * trade.quantity;
  }
  if (!(now - latestTimestamp <= 2 * interval) || tradeQuote <= 0) return null;
  const participation = clamp(tradeQuote / (advQuote * 12), 0, 1);
  if (!(participation > 0)) return null;
  const impact = sigma ** 0.5 * Math.sqrt(participation);
  if (!finite(impact)) return null;
  // Higher expected impact reduces the research sizing suggestion.
  return clamp(1 / (1 + 10 * impact), 0, 1);
}

export const BATCH47_FORMULA_IDS: readonly string[] = [
  'kalman_filter_dynamic_hedge_ratio_sizing',
  'distance_method_pair_selection_signal',
  'square_root_impact_law_sizing',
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
    index: 0, name: 'Kalman Dynamic Hedge Ratio', category: 'mean_reversion_statarb',
    role: 'SIZING', weight: 0.6,
    evaluate: (ctx) => kalmanHedgeRatio(ctx, TIMEFRAME_MS[ctx.timeframe], ctx.now),
  },
  {
    index: 1, name: 'Distance Method Pair Selection', category: 'mean_reversion_statarb',
    role: 'SIGNAL', weight: 0.7,
    evaluate: (ctx) => distanceMethodSignal(ctx, TIMEFRAME_MS[ctx.timeframe], ctx.now),
  },
  {
    index: 2, name: 'Square-Root Market Impact Sizing', category: 'simulation_greeks_risk',
    role: 'SIZING', weight: 0.6,
    evaluate: (ctx) => squareRootImpactSizing(ctx, TIMEFRAME_MS[ctx.timeframe], ctx.now),
  },
];

export function registerBatch47Formulas(engine: QuantFormulaEngine): void {
  for (const definition of DEFINITIONS) {
    engine.registerFormula({
      id: BATCH47_FORMULA_IDS[definition.index]!,
      name: definition.name,
      category: definition.category,
      role: definition.role,
      weight: definition.weight,
      evaluate: definition.evaluate,
    });
  }
}
