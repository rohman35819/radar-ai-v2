/**
 * Deterministic exchange-filter arithmetic and R-multiple math.
 *
 * Fail-closed: an invalid/missing filter field produces a rejection reason,
 * never a silently adjusted order quantity that could exceed the position.
 */
import type { ExitPolicyV1, ProtectionIntent, PositionSnapshot, Side, SymbolFilters } from './contracts.mts';

const EPS = 1e-9;
const clean = (value: number): number => Number(value.toFixed(10));

export type RoundMode = 'floor' | 'ceil' | 'nearest';

export function roundToStep(value: number, step: number, mode: RoundMode): number {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return Number.NaN;
  const units = value / step;
  const rounded = mode === 'floor' ? Math.floor(units + EPS)
    : mode === 'ceil' ? Math.ceil(units - EPS) : Math.round(units);
  return clean(rounded * step);
}

export function isOnStep(value: number, step: number): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return false;
  return Math.abs(value / step - Math.round(value / step)) < 1e-7;
}

export function quantizePrice(value: number, filters: SymbolFilters): number {
  return roundToStep(value, filters.tick_size, 'nearest');
}

/** Always round protective/exit quantities DOWN so they can never exceed the position. */
export function quantizeQuantity(value: number, filters: SymbolFilters): number {
  return roundToStep(value, filters.step_size, 'floor');
}

export function rMultiple(policy: ExitPolicyV1, price: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(policy.initial_risk) || policy.initial_risk <= 0) return Number.NaN;
  const raw = policy.side === 'LONG'
    ? (price - policy.entry_reference_price) / policy.initial_risk
    : (policy.entry_reference_price - price) / policy.initial_risk;
  return clean(raw);
}

export function rPrice(policy: ExitPolicyV1, multiple: number): number {
  const raw = policy.side === 'LONG'
    ? policy.entry_reference_price + multiple * policy.initial_risk
    : policy.entry_reference_price - multiple * policy.initial_risk;
  return clean(raw);
}

export function orderSideForReduce(side: Side): 'BUY' | 'SELL' {
  return side === 'LONG' ? 'SELL' : 'BUY';
}

/**
 * Validate a reduce/protective intent against venue filters and remaining size.
 * Every reject reason is a string code; no raw exchange payload is copied.
 */
export function validateFilters(
  intent: ProtectionIntent,
  filters: SymbolFilters,
  snapshot: PositionSnapshot,
  maxCloseFraction: number,
): readonly string[] {
  const reasons: string[] = [];
  if (!Number.isFinite(intent.quantity) || intent.quantity <= 0) reasons.push('FILTER_INVALID_QUANTITY');
  if (!Number.isFinite(intent.trigger_price) || intent.trigger_price <= 0) reasons.push('FILTER_INVALID_TRIGGER');
  if (!isOnStep(intent.trigger_price, filters.tick_size)) reasons.push('FILTER_TICK_SIZE');
  if (!isOnStep(intent.quantity, filters.step_size)) reasons.push('FILTER_STEP_SIZE');
  if (intent.quantity < filters.min_quantity) reasons.push('FILTER_MIN_QUANTITY');
  if (intent.quantity > filters.max_quantity) reasons.push('FILTER_MAX_QUANTITY');
  if (!intent.close_position && intent.quantity > snapshot.quantity + EPS) reasons.push('FILTER_EXCEEDS_POSITION');
  if (intent.limit_price !== null && !isOnStep(intent.limit_price, filters.tick_size)) reasons.push('FILTER_LIMIT_TICK');
  const notional = intent.trigger_price * intent.quantity;
  if (notional < filters.min_notional - EPS) reasons.push('FILTER_MIN_NOTIONAL');
  if (maxCloseFraction <= 0 || maxCloseFraction > 1) reasons.push('FILTER_INVALID_CLOSE_CAP');
  else if (intent.quantity > snapshot.quantity * maxCloseFraction + EPS) reasons.push('FILTER_CLOSE_CAP_EXCEEDED');
  if (intent.reduce_only !== true && intent.role !== 'take_profit') reasons.push('FILTER_REDUCE_ONLY_REQUIRED');
  return reasons;
}

/** Stop-market triggered by mark price must retain a plausible gap to liquidation. */
export function liquidationSafe(
  policy: ExitPolicyV1,
  stopPrice: number,
  snapshot: PositionSnapshot,
): boolean {
  if (snapshot.liquidation_price === null || !Number.isFinite(snapshot.liquidation_price)
    || snapshot.liquidation_price <= 0) return false;
  const buffer = policy.safety.liquidation_buffer_pct + policy.safety.stress_slippage_bps / 10000;
  if (policy.side === 'LONG') {
    const floor = snapshot.liquidation_price * (1 + buffer);
    return stopPrice > floor;
  }
  const ceiling = snapshot.liquidation_price * (1 - buffer);
  return stopPrice < ceiling;
}
