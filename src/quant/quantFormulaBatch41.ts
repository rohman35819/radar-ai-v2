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
const MIN_RETURNS = 120;
const MAX_RETURNS = 250;
const SOBOL_PATHS = 2_048; // power of two is required for the digital-net balance
const SOBOL_DIMENSIONS = 24;
const HORIZON_BARS = 24;
const UINT32_SCALE = 4_294_967_296;

/**
 * Joe-Kuo new-joe-kuo-6.21201 direction-number initialisers.
 * Data copyright (c) 2008 Frances Y. Kuo and Stephen Joe, BSD-3-Clause.
 * The 24 dimensions are sufficient for the 24-step path; no repeated or
 * synthetic dimensions are used.
 */
const JOE_KUO_POLY: readonly number[] = [
  1, 3, 7, 11, 13, 19, 25, 37, 41, 47, 55, 59,
  61, 67, 91, 97, 103, 109, 115, 131, 137, 143, 145, 157,
];
const JOE_KUO_INITIAL_M: readonly (readonly number[])[] = [
  [1], [1], [1, 3], [1, 3, 1], [1, 1, 1], [1, 1, 3, 3],
  [1, 3, 5, 13], [1, 1, 5, 5, 17], [1, 1, 5, 5, 5], [1, 1, 7, 11, 19],
  [1, 1, 5, 1, 1], [1, 1, 1, 3, 11], [1, 3, 5, 5, 31],
  [1, 3, 3, 9, 7, 49], [1, 1, 1, 15, 21, 21], [1, 3, 1, 13, 27, 49],
  [1, 1, 1, 15, 7, 5], [1, 3, 1, 15, 13, 25], [1, 1, 5, 5, 19, 61],
  [1, 3, 7, 11, 23, 15, 103], [1, 3, 7, 13, 13, 15, 69],
  [1, 1, 3, 13, 7, 35, 63], [1, 3, 5, 9, 1, 25, 53],
  [1, 3, 1, 13, 9, 35, 107],
];

function buildSobolDirections(): readonly (readonly number[])[] {
  return JOE_KUO_POLY.map((polynomial, dimension) => {
    if (dimension === 0) {
      return Array.from({ length: 32 }, (_, bit) => (1 << (31 - bit)) >>> 0);
    }
    const degree = 31 - Math.clz32(polynomial);
    const coefficient = (polynomial - (1 << degree) - 1) / 2;
    const initial = JOE_KUO_INITIAL_M[dimension];
    if (!initial || initial.length !== degree) throw new Error('SOBOL_DIRECTION_TABLE_INVALID');
    const m = new Array<number>(32).fill(0);
    for (let bit = 0; bit < degree; bit += 1) {
      const value = initial[bit];
      if (value === undefined || value <= 0 || value >= 2 ** (bit + 1) || value % 2 !== 1) {
        throw new Error('SOBOL_INITIAL_DIRECTION_INVALID');
      }
      m[bit] = value;
    }
    for (let bit = degree; bit < 32; bit += 1) {
      const base = m[bit - degree];
      if (base === undefined) throw new Error('SOBOL_DIRECTION_RECURRENCE_INVALID');
      let value = (base ^ (base << degree)) >>> 0;
      for (let k = 1; k < degree; k += 1) {
        if (((coefficient >>> (degree - 1 - k)) & 1) === 1) {
          const prior = m[bit - k];
          if (prior === undefined) throw new Error('SOBOL_DIRECTION_RECURRENCE_INVALID');
          value = (value ^ (prior << k)) >>> 0;
        }
      }
      m[bit] = value;
    }
    return m.map((value, bit) => (value << (31 - bit)) >>> 0);
  });
}

const SOBOL_DIRECTIONS = buildSobolDirections();

function splitMix32(value: number): number {
  let z = (value + 0x9e3779b9) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

export function createSobolSampler(dimensions: number, seed: number): (index: number) => number[] {
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > SOBOL_DIMENSIONS ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
    throw new Error('SOBOL_SAMPLER_ARGUMENT_INVALID');
  }
  const shifts = Array.from({ length: dimensions }, (_, dimension) =>
    seed === 0 ? 0 : splitMix32((seed ^ Math.imul(dimension + 1, 0x9e3779b9)) >>> 0));
  return (index: number): number[] => {
    if (!Number.isInteger(index) || index < 0 || index >= SOBOL_PATHS) {
      throw new Error('SOBOL_INDEX_OUT_OF_RANGE');
    }
    const gray = index ^ (index >>> 1);
    return Array.from({ length: dimensions }, (_, dimension) => {
      const directions = SOBOL_DIRECTIONS[dimension];
      const shift = shifts[dimension];
      if (!directions || shift === undefined) throw new Error('SOBOL_DIMENSION_MISSING');
      let cell = 0;
      for (let bit = 0; bit < 32; bit += 1) {
        if (((gray >>> bit) & 1) === 1) {
          const direction = directions[bit];
          if (direction === undefined) throw new Error('SOBOL_DIRECTION_MISSING');
          cell = (cell ^ direction) >>> 0;
        }
      }
      const scrambled = (cell ^ shift) >>> 0;
      return (scrambled + 0.5) / UINT32_SCALE;
    });
  };
}

export function inverseNormalCdf(probability: number): number | null {
  if (!Number.isFinite(probability) || probability <= 0 || probability >= 1) return null;
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const low = 0.02425;
  const high = 1 - low;
  let result: number;
  if (probability < low) {
    const q = Math.sqrt(-2 * Math.log(probability));
    result = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (probability > high) {
    const q = Math.sqrt(-2 * Math.log(1 - probability));
    result = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else {
    const q = probability - 0.5;
    const r = q * q;
    result = (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q /
      (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  }
  return Number.isFinite(result) ? result : null;
}

function strictLogReturns(candles: readonly Candle[], now: number, intervalMs: number): number[] | null {
  if (!Number.isFinite(now) || candles.length < MIN_RETURNS + 1) return null;
  const returns: number[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;
  let previousClose: number | null = null;
  for (const candle of candles) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previousTime ||
        candle.openTime > now || !Number.isFinite(candle.close) || candle.close <= 0) return null;
    if (previousTime !== Number.NEGATIVE_INFINITY && candle.openTime - previousTime !== intervalMs) return null;
    if (previousClose !== null) {
      const value = Math.log(candle.close / previousClose);
      if (!Number.isFinite(value)) return null;
      returns.push(value);
    }
    previousTime = candle.openTime;
    previousClose = candle.close;
  }
  return returns.length >= MIN_RETURNS ? returns.slice(-MAX_RETURNS) : null;
}

function sampleMoments(values: readonly number[]): { mean: number; deviation: number } | null {
  if (values.length < MIN_RETURNS || values.some((value) => !Number.isFinite(value))) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  const deviation = Math.sqrt(variance);
  return Number.isFinite(mean) && Number.isFinite(deviation) && deviation > 1e-10
    ? { mean, deviation } : null;
}

function pathMaximumDrawdown(mean: number, deviation: number, normals: readonly number[]): number | null {
  let cumulative = 0;
  let peak = 0;
  let maximum = 0;
  for (const normal of normals) {
    cumulative += mean + deviation * normal;
    if (!Number.isFinite(cumulative)) return null;
    peak = Math.max(peak, cumulative);
    maximum = Math.max(maximum, peak - cumulative);
  }
  return Number.isFinite(maximum) ? maximum : null;
}

export interface SobolDrawdownEstimate {
  readonly score: number;
  readonly expectedDrawdown: number;
  readonly sampleCount: number;
  readonly dimensionCount: number;
}

export function estimateSobolDrawdown(context: FormulaContext): SobolDrawdownEstimate | null {
  const interval = TIMEFRAME_MS[context.timeframe];
  const returns = strictLogReturns(context.candles, context.now, interval);
  const seed = context.config.seed;
  if (!returns || !Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) return null;
  const moments = sampleMoments(returns);
  if (!moments) return null;
  const sample = createSobolSampler(SOBOL_DIMENSIONS, seed);
  let totalDrawdown = 0;
  for (let path = 0; path < SOBOL_PATHS; path += 1) {
    const uniforms = sample(path);
    const normals: number[] = [];
    for (const uniform of uniforms) {
      const normal = inverseNormalCdf(uniform);
      if (normal === null) return null;
      normals.push(normal);
    }
    const drawdown = pathMaximumDrawdown(moments.mean, moments.deviation, normals);
    if (drawdown === null) return null;
    totalDrawdown += drawdown;
  }
  const expectedDrawdown = totalDrawdown / SOBOL_PATHS;
  const budget = 3 * moments.deviation * Math.sqrt(HORIZON_BARS);
  if (!Number.isFinite(expectedDrawdown) || !Number.isFinite(budget) || budget <= 0) return null;
  return {
    score: Math.max(0, Math.min(1, 1 - expectedDrawdown / budget)),
    expectedDrawdown,
    sampleCount: SOBOL_PATHS,
    dimensionCount: SOBOL_DIMENSIONS,
  };
}

export const BATCH41_FORMULA_IDS: readonly string[] = ['sobol_qmc_expected_drawdown_risk_filter'];

export function registerBatch41Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'sobol_qmc_expected_drawdown_risk_filter',
    name: 'Sobol Quasi-Monte Carlo Expected Drawdown Risk Filter',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.8,
    evaluate: (context) => estimateSobolDrawdown(context)?.score ?? null,
  });
}
