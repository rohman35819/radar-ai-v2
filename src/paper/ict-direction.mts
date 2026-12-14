/**
 * Shared, fail-closed mapping from the ICT decision ledger vocabulary to the
 * paper/Quant side vocabulary.
 *
 * `nexus.quant_ict_scan_results.ict_bias` is constrained to
 * BULLISH | BEARISH | NEUTRAL. The paper adapters previously treated that field
 * as if it were already LONG | SHORT, so every genuine ACCEPTED ledger row was
 * rejected as DIRECTION_INVALID / TRADE_PLAN_DIRECTION_INVALID. LONG and SHORT
 * remain accepted for legacy/native proposal files.
 */

export type PaperDirection = 'LONG' | 'SHORT';

export function ictBiasToDirection(value: unknown): PaperDirection | null {
  if (typeof value !== 'string') return null;
  const normalized = value.toUpperCase();
  if (normalized === 'BULLISH' || normalized === 'LONG') return 'LONG';
  if (normalized === 'BEARISH' || normalized === 'SHORT') return 'SHORT';
  return null;
}
