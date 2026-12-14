/**
 * Fail-closed market-input selection for the Quant formula engine.
 *
 * A symbol must never be compared with itself as benchmark/peer: correlation,
 * hedge-ratio and spread formulas then collapse to a structurally degenerate
 * value (corr = 1, hedge = 1, spread = 0). Those zeros are counted as risk
 * evidence and suppress `riskFilterStrength`, even though they carry no market
 * information. This module selects an external benchmark and peers only;
 * thresholds and formula implementations are untouched.
 */

export interface BenchmarkInput<T> {
  readonly symbol: string;
  readonly series: Readonly<Record<string, readonly T[]>>;
}

export interface BenchmarkSelection<T> {
  readonly benchmarkSymbol: string;
  readonly benchmarkCandles: readonly T[];
  readonly peerCandles: Readonly<Record<string, readonly T[]>>;
  /** True when the engine's own symbol was removed from the inputs. */
  readonly selfExcluded: boolean;
  /** Fail-closed label recorded in the analysis evidence. */
  readonly source: 'external-benchmark-v1';
}

const SYMBOL_RE = /^[A-Z0-9]{2,15}USDT$/;

/**
 * Pick BTCUSDT as benchmark for non-BTC targets and ETHUSDT for BTCUSDT.
 * Returns null when no external series exists: callers must fail closed rather
 * than evaluate stat-arb formulas against the target's own candles.
 */
export function selectExternalBenchmark<T>(input: BenchmarkInput<T>): BenchmarkSelection<T> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const symbol = typeof input.symbol === 'string' ? input.symbol.toUpperCase() : '';
  const series = input.series;
  if (!SYMBOL_RE.test(symbol) || !series || typeof series !== 'object' || Array.isArray(series)) return null;

  const external = Object.keys(series)
    .filter((key) => key !== symbol && SYMBOL_RE.test(key) && Array.isArray(series[key]) && (series[key] as readonly T[]).length > 0)
    .sort();
  if (external.length === 0) return null;

  const benchmarkSymbol = symbol === 'BTCUSDT' && external.includes('ETHUSDT')
    ? 'ETHUSDT'
    : external.includes('BTCUSDT') ? 'BTCUSDT' : external[0]!;

  const peerCandles: Record<string, readonly T[]> = {};
  for (const key of external) peerCandles[key] = series[key]!;

  return Object.freeze({
    benchmarkSymbol,
    benchmarkCandles: series[benchmarkSymbol]!,
    peerCandles: Object.freeze(peerCandles),
    selfExcluded: Object.prototype.hasOwnProperty.call(series, symbol),
    source: 'external-benchmark-v1',
  });
}
