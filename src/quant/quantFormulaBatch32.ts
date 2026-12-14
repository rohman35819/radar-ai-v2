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
const BIN_COUNT = 4;
const SURROGATE_COUNT = 24;
const EPSILON = 1e-10;

function strictCloses(candles: readonly Candle[], now: number, intervalMs: number): {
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
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const previous = closes[i - 1];
    const current = closes[i];
    if (previous === undefined || current === undefined) return null;
    const value = Math.log(current / previous);
    if (!Number.isFinite(value)) return null;
    returns.push(value);
  }
  return returns.length >= MIN_RETURNS ? returns : null;
}

/** Equal-frequency discretization with tied quantile edges collapsed. */
function discretize(values: readonly number[]): number[] | null {
  if (values.length < MIN_RETURNS || values.some((value) => !Number.isFinite(value))) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const edges: number[] = [];
  for (let bin = 1; bin < BIN_COUNT; bin += 1) {
    const index = Math.floor((bin * sorted.length) / BIN_COUNT);
    const edge = sorted[index];
    if (edge !== undefined && (edges.length === 0 || edge > edges[edges.length - 1]!) &&
        edge < sorted[sorted.length - 1]!) edges.push(edge);
  }
  if (edges.length < 2) return null;
  const states = values.map((value) => {
    let state = 0;
    while (state < edges.length && value > (edges[state] ?? Number.POSITIVE_INFINITY)) state += 1;
    return state;
  });
  return new Set(states).size >= 3 ? states : null;
}

/**
 * Plug-in conditional mutual information in bits:
 * TE(X→Y) = I(Y_t ; X_(t-1) | Y_(t-1)).
 */
function transferEntropyBits(
  targetNow: readonly number[],
  targetPast: readonly number[],
  sourcePast: readonly number[],
): number | null {
  const n = targetNow.length;
  if (n < MIN_RETURNS - 1 || targetPast.length !== n || sourcePast.length !== n) return null;
  const joint = new Uint32Array(64);
  const sourceCondition = new Uint32Array(16);
  const targetCondition = new Uint32Array(16);
  const targetPastCount = new Uint32Array(4);

  for (let i = 0; i < n; i += 1) {
    const yNow = targetNow[i];
    const yPast = targetPast[i];
    const xPast = sourcePast[i];
    if (yNow === undefined || yPast === undefined || xPast === undefined) return null;
    const tripleKey = yNow * 16 + yPast * 4 + xPast;
    joint[tripleKey] = (joint[tripleKey] ?? 0) + 1;
    const sourceKey = yPast * 4 + xPast;
    sourceCondition[sourceKey] = (sourceCondition[sourceKey] ?? 0) + 1;
    const targetKey = yNow * 4 + yPast;
    targetCondition[targetKey] = (targetCondition[targetKey] ?? 0) + 1;
    targetPastCount[yPast] = (targetPastCount[yPast] ?? 0) + 1;
  }

  let information = 0;
  for (let yNow = 0; yNow < BIN_COUNT; yNow += 1) {
    for (let yPast = 0; yPast < BIN_COUNT; yPast += 1) {
      for (let xPast = 0; xPast < BIN_COUNT; xPast += 1) {
        const count = joint[yNow * 16 + yPast * 4 + xPast] ?? 0;
        if (count === 0) continue;
        const sourceCount = sourceCondition[yPast * 4 + xPast] ?? 0;
        const targetCount = targetCondition[yNow * 4 + yPast] ?? 0;
        const pastCount = targetPastCount[yPast] ?? 0;
        if (sourceCount === 0 || targetCount === 0 || pastCount === 0) return null;
        information += (count / n) * Math.log2((count * pastCount) / (sourceCount * targetCount));
      }
    }
  }
  return Number.isFinite(information) ? Math.max(0, information) : null;
}

/** Subtracts a deterministic circular-shift null mean to reduce plug-in bias. */
function biasAdjustedTransferEntropy(
  targetNow: readonly number[],
  targetPast: readonly number[],
  sourcePast: readonly number[],
): number | null {
  const observed = transferEntropyBits(targetNow, targetPast, sourcePast);
  if (observed === null) return null;
  const n = sourcePast.length;
  let nullTotal = 0;
  for (let surrogate = 0; surrogate < SURROGATE_COUNT; surrogate += 1) {
    const shift = 5 + Math.floor((surrogate * (n - 10)) / SURROGATE_COUNT);
    const shifted = new Array<number>(n);
    for (let i = 0; i < n; i += 1) shifted[i] = sourcePast[(i + shift) % n] ?? 0;
    const nullValue = transferEntropyBits(targetNow, targetPast, shifted);
    if (nullValue === null) return null;
    nullTotal += nullValue;
  }
  return Math.max(0, observed - nullTotal / SURROGATE_COUNT);
}

function evaluateTransferEntropySignal(context: FormulaContext): number | null {
  const intervalMs = TIMEFRAME_MS[context.timeframe];
  if (!Number.isFinite(context.now) || !Number.isFinite(intervalMs)) return null;
  const target = strictCloses(context.candles, context.now, intervalMs);
  if (!target) return null;
  const targetReturns = logReturns(target.closes);
  if (!targetReturns) return null;
  const targetStates = discretize(targetReturns);
  if (!targetStates) return null;
  const targetPast = targetStates.slice(0, -1);
  const targetNow = targetStates.slice(1);

  let weightedDirection = 0;
  let totalInformationLead = 0;
  let validPeers = 0;
  for (const peerCandles of Object.values(context.peerCandles)) {
    const peer = strictCloses(peerCandles, context.now, intervalMs);
    if (!peer || peer.timestamps.length !== target.timestamps.length ||
        peer.timestamps.some((timestamp, index) => timestamp !== target.timestamps[index])) continue;
    const peerReturns = logReturns(peer.closes);
    if (!peerReturns || peerReturns.length !== targetReturns.length) continue;
    const peerStates = discretize(peerReturns);
    if (!peerStates) continue;
    const peerPast = peerStates.slice(0, -1);
    const peerNow = peerStates.slice(1);

    const peerToTarget = biasAdjustedTransferEntropy(targetNow, targetPast, peerPast);
    const targetToPeer = biasAdjustedTransferEntropy(peerNow, peerPast, targetPast);
    if (peerToTarget === null || targetToPeer === null) continue;
    validPeers += 1;

    const lead = peerToTarget - targetToPeer;
    const magnitude = Math.abs(lead);
    if (magnitude <= EPSILON) continue;
    const leadingReturn = lead > 0
      ? peerReturns[peerReturns.length - 1]
      : targetReturns[targetReturns.length - 1];
    if (leadingReturn === undefined || !Number.isFinite(leadingReturn)) continue;
    weightedDirection += Math.sign(leadingReturn) * magnitude;
    totalInformationLead += magnitude;
  }

  if (validPeers === 0) return null;
  if (totalInformationLead <= EPSILON) return 0;
  return Math.max(-1, Math.min(1, weightedDirection / totalInformationLead));
}

export const BATCH32_FORMULA_IDS: readonly string[] = ['transfer_entropy_directional_signal'];

export function registerBatch32Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'transfer_entropy_directional_signal',
    name: 'Transfer Entropy Directional Signal (Circular-Shift Corrected)',
    category: 'simulation_greeks_risk',
    role: 'SIGNAL',
    weight: 0.6,
    evaluate: evaluateTransferEntropySignal,
  });
}
