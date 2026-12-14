import type { FormulaContext, QuantFormulaEngine } from './quantEngine.ts';

const TIMEFRAME_INTERVALS: Readonly<Record<string, number>> = {
  M5: 300_000,
  M15: 900_000,
  M30: 1_800_000,
  H1: 3_600_000,
  H4: 14_400_000,
  D1: 86_400_000,
  W1: 604_800_000,
};

const PERIODS_PER_YEAR: Readonly<Record<string, number>> = {
  M5: 365 * 24 * 12,
  M15: 365 * 24 * 4,
  M30: 365 * 24 * 2,
  H1: 365 * 24,
  H4: 365 * 6,
  D1: 365,
  W1: 52,
};

/**
 * Information Ratio from exact-timestamp strategy equity and benchmark closes.
 * Missing or misaligned strategy equity is unavailable; never proxy with asset OHLCV.
 */
function informationRatioRiskFilter(context: FormulaContext): number | null {
  const equity = context.equityCurve;
  const benchmark = context.benchmarkCandles;
  const interval = TIMEFRAME_INTERVALS[context.timeframe];
  const annualPeriods = PERIODS_PER_YEAR[context.timeframe];
  if (!Number.isFinite(context.now) || !equity || equity.length < 61 ||
      !benchmark || benchmark.length < 61 || !interval || !annualPeriods) return null;

  const benchmarkByTime = new Map<number, number>();
  let previousBenchmarkTime = Number.NEGATIVE_INFINITY;
  for (const candle of benchmark) {
    if (!Number.isFinite(candle.openTime) || candle.openTime <= previousBenchmarkTime ||
        candle.openTime > context.now || !Number.isFinite(candle.close) || candle.close <= 0 ||
        benchmarkByTime.has(candle.openTime)) return null;
    benchmarkByTime.set(candle.openTime, candle.close);
    previousBenchmarkTime = candle.openTime;
  }

  const alignedBenchmark: number[] = [];
  const activeReturns: number[] = [];
  let previousEquityTime = Number.NEGATIVE_INFINITY;
  let previousEquity = 0;
  for (let index = 0; index < equity.length; index += 1) {
    const point = equity[index];
    if (!point || !Number.isFinite(point.timestamp) || point.timestamp <= previousEquityTime ||
        point.timestamp > context.now || !Number.isFinite(point.equity) || point.equity <= 0) return null;
    if (index > 0 && point.timestamp - previousEquityTime !== interval) return null;
    const benchmarkClose = benchmarkByTime.get(point.timestamp);
    if (benchmarkClose === undefined) return null;
    if (index > 0) {
      const strategyReturn = Math.log(point.equity / previousEquity);
      const priorBenchmark = alignedBenchmark[index - 1];
      if (priorBenchmark === undefined || !(priorBenchmark > 0)) return null;
      const benchmarkReturn = Math.log(benchmarkClose / priorBenchmark);
      const activeReturn = strategyReturn - benchmarkReturn;
      if (!Number.isFinite(activeReturn)) return null;
      activeReturns.push(activeReturn);
    }
    alignedBenchmark.push(benchmarkClose);
    previousEquityTime = point.timestamp;
    previousEquity = point.equity;
  }

  if (activeReturns.length < 60) return null;
  const average = activeReturns.reduce((sum, value) => sum + value, 0) / activeReturns.length;
  const variance = activeReturns.reduce((sum, value) => sum + (value - average) ** 2, 0) / (activeReturns.length - 1);
  const trackingError = Math.sqrt(variance);
  if (!(trackingError > 1e-12) || !Number.isFinite(trackingError)) return null;
  const ratio = (average / trackingError) * Math.sqrt(annualPeriods);
  if (!Number.isFinite(ratio)) return null;
  return Math.max(0, Math.min(1, 0.5 + 0.5 * Math.tanh(ratio)));
}


export const BATCH27_FORMULA_IDS: readonly string[] = ['information_ratio_risk_filter'];

export function registerBatch27Formulas(engine: QuantFormulaEngine): void {
  engine.registerFormula({
    id: 'information_ratio_risk_filter',
    name: 'Information Ratio (Strategy vs Benchmark)',
    category: 'simulation_greeks_risk',
    role: 'RISK_FILTER',
    weight: 0.8,
    evaluate: informationRatioRiskFilter,
  });
}
