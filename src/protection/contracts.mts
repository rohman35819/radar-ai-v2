/**
 * Versioned contracts for the RADAR AI V2 protection engine.
 *
 * These types describe desired state, exchange-acknowledged state and audit
 * provenance. They are deliberately separate from the read-only Exchange Hub
 * adapter and from the research-only quant engine. No credential, API secret,
 * withdrawal capability or live-order default exists in this module.
 *
 * Reference: issue #260 (P0, paper/testnet only).
 */

export type Side = 'LONG' | 'SHORT';
export type PositionMode = 'one-way' | 'hedge';
export type MarginMode = 'isolated' | 'cross';
export type ProtectiveRole = 'stop_loss' | 'take_profit' | 'runner_stop' | 'trailing_stop';
export type OrderSide = 'BUY' | 'SELL';
export type OrderStatus = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'EXPIRED' | 'REJECTED';
export type WorkingType = 'MARK_PRICE' | 'CONTRACT_PRICE';
export type AckStatus = 'accepted' | 'rejected' | 'timeout';
export type AckClassification =
  | 'acknowledged'
  | 'exchange_rejected'
  | 'exchange_timeout'
  | 'network_error'
  | 'invalid';

export type ProtectionState =
  | 'ENTRY_PENDING_PROTECTION'
  | 'FIXED_PROTECTED'
  | 'RUNNER_ARMING'
  | 'RUNNER_ACTIVE'
  | 'FAILSAFE_MANAGEMENT'
  | 'EXIT_PENDING_RECONCILIATION'
  | 'CLOSED_CONFIRMED'
  | 'SAFE_MODE';

export interface SymbolFilters {
  readonly tick_size: number;
  readonly step_size: number;
  readonly min_quantity: number;
  readonly max_quantity: number;
  readonly min_notional: number;
}

export interface ExitLegV1 {
  readonly role: 'take_profit';
  readonly r_multiple: number;
  /** Fraction of the ORIGINAL position quantity closed by this leg. */
  readonly fraction_of_original: number;
  readonly trigger_price: number;
}

export interface TrailingPolicyV1 {
  /** exchange_native protection keeps working while app/AI are offline. */
  readonly mode: 'exchange_native' | 'deterministic_worker';
  readonly activation_r: number;
  readonly step_r: number;
  readonly distance_r: number;
}

export interface FallbackPolicyV1 {
  readonly mode: 'deterministic_ratchet' | 'fixed_stop';
  readonly ratchet_step_r: number;
  readonly max_holding_minutes: number;
  /** Free providers only. Paid providers are never a fallback. */
  readonly provider_allowlist: readonly string[];
}

export interface SafetyPolicyV1 {
  /** Required gap between stop trigger and liquidation price, fraction. */
  readonly liquidation_buffer_pct: number;
  /** Stress assumption for stop-market gap, fraction. */
  readonly stress_slippage_bps: number;
  readonly max_data_age_ms: number;
  /** A single close command can never exceed this fraction of remaining quantity. */
  readonly max_close_fraction: number;
}

export interface ExitPolicyV1 {
  readonly schema_version: 1;
  readonly policy_id: string;
  readonly symbol: string;
  readonly side: Side;
  readonly position_mode: PositionMode;
  readonly margin_mode: MarginMode;
  readonly entry_reference_price: number;
  /** Absolute price distance equal to 1R at entry. Never widened afterwards. */
  readonly initial_risk: number;
  /** Initial protective stop. LONG ratchets up-only, SHORT down-only. */
  readonly initial_stop_price: number;
  readonly initial_target_r: number;
  readonly planned_quantity: number;
  readonly ladder: readonly ExitLegV1[];
  readonly runner_fraction: number;
  readonly trailing: TrailingPolicyV1;
  readonly fallback: FallbackPolicyV1;
  readonly safety: SafetyPolicyV1;
  readonly ai_required_for_entry: boolean;
  readonly created_at: string;
  readonly provenance_ref: string;
}

export interface PositionSnapshot {
  readonly symbol: string;
  readonly side: Side;
  readonly position_mode: PositionMode;
  readonly margin_mode: MarginMode;
  /** Actually filled remaining quantity, not the intended entry quantity. */
  readonly quantity: number;
  readonly entry_price: number;
  readonly mark_price: number;
  readonly last_price: number;
  readonly liquidation_price: number | null;
  readonly observed_at: string;
  readonly source: string;
}

export interface ProtectionIntent {
  readonly client_order_id: string;
  readonly symbol: string;
  readonly role: ProtectiveRole;
  readonly order_side: OrderSide;
  readonly position_side: Side | null;
  readonly quantity: number;
  readonly reduce_only: boolean;
  readonly close_position: boolean;
  readonly trigger_price: number;
  readonly limit_price: number | null;
  readonly working_type: WorkingType;
  /** Native exchange trailing: activation price and callback rate (0.1..20%). */
  readonly activate_price: number | null;
  readonly callback_rate: number | null;
  readonly policy_id: string;
  readonly policy_version: 1;
  readonly generation: number;
  /** Old acknowledged order this intent is intended to replace, if any. */
  readonly replace_of_order_id: string | null;
  readonly created_at: string;
  readonly reason: string;
}

export interface ExchangeAck {
  readonly client_order_id: string;
  readonly order_id: string | null;
  readonly status: AckStatus;
  readonly order_state: OrderStatus | null;
  readonly filled_quantity: number;
  readonly reason_code: string | null;
  readonly observed_at: string;
  readonly classification: AckClassification;
}

export interface ProtectiveOrderSnapshot {
  readonly order_id: string;
  readonly client_order_id: string;
  readonly role: ProtectiveRole;
  readonly quantity: number;
  readonly trigger_price: number;
  readonly status: OrderStatus;
  readonly reduce_only: boolean;
  readonly close_position: boolean;
  readonly position_side: Side | null;
  readonly working_type: WorkingType;
  readonly acknowledged_at: string;
}

export interface AuditEvent {
  readonly event_id: string;
  readonly at: string;
  readonly actor: 'entry' | 'nexus' | 'watchdog' | 'system';
  readonly state_from: ProtectionState;
  readonly state_to: ProtectionState;
  readonly policy_id: string | null;
  readonly request_id: string;
  readonly action: string;
  readonly decision: 'accepted' | 'rejected' | 'no_action';
  readonly reasons: readonly string[];
  readonly evidence: {
    readonly order_id: string | null;
    readonly client_order_id: string | null;
    readonly classification: AckClassification | null;
    readonly acknowledged_at: string | null;
  } | null;
  readonly provenance_ref: string;
  readonly redacted: true;
}

export interface IdempotencyRecord {
  readonly key: string;
  readonly status: 'pending' | 'completed' | 'failed';
  readonly result_ack: ExchangeAck | null;
  readonly created_at: string;
}

export interface ProtectionRecord {
  readonly schema_version: 1;
  readonly position_key: string;
  readonly state: ProtectionState;
  readonly policy: ExitPolicyV1 | null;
  readonly protected_for_quantity: number;
  readonly desired: readonly ProtectionIntent[];
  readonly acknowledged: readonly ProtectiveOrderSnapshot[];
  readonly idempotency: Readonly<Record<string, IdempotencyRecord>>;
  readonly quota_available: boolean;
  readonly ai_provider: string | null;
  readonly kill_switch: boolean;
  readonly paused: boolean;
  readonly consecutive_failures: number;
  readonly circuit_open_until_ms: number;
  readonly last_heartbeat_at: string;
  readonly last_reconcile_at: string;
  readonly audit: readonly AuditEvent[];
}

export function positionKey(symbol: string, side: Side, mode: PositionMode): string {
  return `${symbol}|${side}|${mode}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function positive(value: unknown): value is number {
  return finite(value) && value > 0;
}
function iso(value: unknown): value is string {
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}
function arr(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function isSymbolFilters(value: unknown): value is SymbolFilters {
  return isObject(value) && positive(value.tick_size) && positive(value.step_size)
    && positive(value.min_quantity) && positive(value.max_quantity) && finite(value.min_notional)
    && value.min_notional >= 0 && value.max_quantity >= value.min_quantity;
}

export function isExitPolicyV1(value: unknown): value is ExitPolicyV1 {
  if (!isObject(value) || value.schema_version !== 1 || typeof value.policy_id !== 'string'
    || !value.policy_id || typeof value.symbol !== 'string' || !value.symbol
    || !oneOf(value.side, ['LONG', 'SHORT']) || !oneOf(value.position_mode, ['one-way', 'hedge'])
    || !oneOf(value.margin_mode, ['isolated', 'cross']) || !positive(value.entry_reference_price)
    || !positive(value.initial_risk) || !positive(value.initial_stop_price)
    || !positive(value.initial_target_r) || !positive(value.planned_quantity)
    || !isObject(value.trailing) || !isObject(value.fallback) || !isObject(value.safety)
    || !arr(value.ladder) || !positive(value.runner_fraction) || value.runner_fraction > 1
    || typeof value.ai_required_for_entry !== 'boolean' || !iso(value.created_at)
    || typeof value.provenance_ref !== 'string') return false;
  const trailing = value.trailing;
  if (!oneOf(trailing.mode, ['exchange_native', 'deterministic_worker'])
    || !finite(trailing.activation_r) || !positive(trailing.step_r) || !positive(trailing.distance_r)) return false;
  const fallback = value.fallback;
  if (!oneOf(fallback.mode, ['deterministic_ratchet', 'fixed_stop'])
    || !positive(fallback.ratchet_step_r) || !finite(fallback.max_holding_minutes)
    || fallback.max_holding_minutes < 0 || !arr(fallback.provider_allowlist)
    || !fallback.provider_allowlist.every((p) => typeof p === 'string' && p.length > 0)) return false;
  const safety = value.safety;
  if (!finite(safety.liquidation_buffer_pct) || safety.liquidation_buffer_pct < 0
    || !finite(safety.stress_slippage_bps) || safety.stress_slippage_bps < 0
    || !positive(safety.max_data_age_ms) || !positive(safety.max_close_fraction)
    || safety.max_close_fraction > 1) return false;
  return value.ladder.every((leg) => isObject(leg) && leg.role === 'take_profit'
    && positive(leg.r_multiple) && positive(leg.fraction_of_original)
    && leg.fraction_of_original <= 1 && positive(leg.trigger_price));
}

export function isPositionSnapshot(value: unknown): value is PositionSnapshot {
  if (!isObject(value) || typeof value.symbol !== 'string' || !value.symbol
    || !oneOf(value.side, ['LONG', 'SHORT']) || !oneOf(value.position_mode, ['one-way', 'hedge'])
    || !oneOf(value.margin_mode, ['isolated', 'cross']) || !finite(value.quantity)
    || value.quantity < 0 || !positive(value.entry_price) || !positive(value.mark_price)
    || !positive(value.last_price) || !iso(value.observed_at)
    || typeof value.source !== 'string' || !value.source) return false;
  return value.liquidation_price === null || positive(value.liquidation_price);
}

export function isProtectionIntent(value: unknown): value is ProtectionIntent {
  return isObject(value) && typeof value.client_order_id === 'string' && !!value.client_order_id
    && typeof value.symbol === 'string' && oneOf(value.role, ['stop_loss', 'take_profit', 'runner_stop', 'trailing_stop'])
    && oneOf(value.order_side, ['BUY', 'SELL'])
    && (value.position_side === null || oneOf(value.position_side, ['LONG', 'SHORT']))
    && positive(value.quantity) && typeof value.reduce_only === 'boolean'
    && typeof value.close_position === 'boolean' && positive(value.trigger_price)
    && (value.limit_price === null || positive(value.limit_price))
    && oneOf(value.working_type, ['MARK_PRICE', 'CONTRACT_PRICE'])
    && (value.activate_price === null || positive(value.activate_price))
    && (value.callback_rate === null || (finite(value.callback_rate) && value.callback_rate >= 0.1 && value.callback_rate <= 20))
    && (value.activate_price === null) === (value.callback_rate === null)
    && typeof value.policy_id === 'string' && value.policy_version === 1
    && finite(value.generation) && value.generation >= 0
    && (value.replace_of_order_id === null || typeof value.replace_of_order_id === 'string')
    && iso(value.created_at) && typeof value.reason === 'string';
}

export function isExchangeAck(value: unknown): value is ExchangeAck {
  return isObject(value) && typeof value.client_order_id === 'string'
    && oneOf(value.status, ['accepted', 'rejected', 'timeout'])
    && (value.order_id === null || typeof value.order_id === 'string')
    && (value.order_state === null || oneOf(value.order_state, ['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'EXPIRED', 'REJECTED']))
    && finite(value.filled_quantity) && value.filled_quantity >= 0
    && (value.reason_code === null || typeof value.reason_code === 'string')
    && iso(value.observed_at)
    && oneOf(value.classification, ['acknowledged', 'exchange_rejected', 'exchange_timeout', 'network_error', 'invalid']);
}

export function isProtectionRecord(value: unknown): value is ProtectionRecord {
  if (!isObject(value) || value.schema_version !== 1 || typeof value.position_key !== 'string'
    || !oneOf(value.state, ['ENTRY_PENDING_PROTECTION', 'FIXED_PROTECTED', 'RUNNER_ARMING', 'RUNNER_ACTIVE',
      'FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION', 'CLOSED_CONFIRMED', 'SAFE_MODE'])
    || (value.policy !== null && !isExitPolicyV1(value.policy))
    || !finite(value.protected_for_quantity) || value.protected_for_quantity < 0
    || !arr(value.desired) || !arr(value.acknowledged) || !isObject(value.idempotency)
    || typeof value.quota_available !== 'boolean' || typeof value.kill_switch !== 'boolean'
    || typeof value.paused !== 'boolean' || !finite(value.consecutive_failures)
    || !finite(value.circuit_open_until_ms) || !iso(value.last_heartbeat_at)
    || !iso(value.last_reconcile_at) || !arr(value.audit)) return false;
  if (value.ai_provider !== null && typeof value.ai_provider !== 'string') return false;
  return value.desired.every(isProtectionIntent)
    && value.acknowledged.every((o) => isObject(o) && typeof o.order_id === 'string' && !!o.order_id
      && typeof o.client_order_id === 'string' && !!o.client_order_id
      && oneOf(o.role, ['stop_loss', 'take_profit', 'runner_stop', 'trailing_stop'])
      && positive(o.quantity) && positive(o.trigger_price)
      && oneOf(o.status, ['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'EXPIRED', 'REJECTED'])
      && typeof o.reduce_only === 'boolean' && typeof o.close_position === 'boolean'
      && (o.position_side === null || oneOf(o.position_side, ['LONG', 'SHORT']))
      && oneOf(o.working_type, ['MARK_PRICE', 'CONTRACT_PRICE']) && iso(o.acknowledged_at)
      && (o.reduce_only || o.close_position))
    && Object.values(value.idempotency).every((r) => isObject(r) && typeof r.key === 'string'
      && oneOf(r.status, ['pending', 'completed', 'failed']) && (r.result_ack === null || isExchangeAck(r.result_ack))
      && iso(r.created_at))
    && value.audit.every((e) => isObject(e) && typeof e.event_id === 'string' && !!e.event_id
      && iso(e.at) && oneOf(e.actor, ['entry', 'nexus', 'watchdog', 'system'])
      && oneOf(e.state_from, ['ENTRY_PENDING_PROTECTION', 'FIXED_PROTECTED', 'RUNNER_ARMING', 'RUNNER_ACTIVE',
        'FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION', 'CLOSED_CONFIRMED', 'SAFE_MODE'])
      && oneOf(e.state_to, ['ENTRY_PENDING_PROTECTION', 'FIXED_PROTECTED', 'RUNNER_ARMING', 'RUNNER_ACTIVE',
        'FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION', 'CLOSED_CONFIRMED', 'SAFE_MODE'])
      && (e.policy_id === null || typeof e.policy_id === 'string')
      && typeof e.request_id === 'string' && typeof e.action === 'string'
      && oneOf(e.decision, ['accepted', 'rejected', 'no_action']) && arr(e.reasons)
      && e.reasons.every((r) => typeof r === 'string') && typeof e.provenance_ref === 'string'
      && (e.evidence === null || isObject(e.evidence))
      && e.redacted === true);
}

/** Remove anything that could carry a credential or private payload before audit. */
export function scrubString(value: string): string {
  return value
    .replace(/Bearer\s+[^\s,"']+/gi, 'Bearer [REDACTED]')
    .replace(/x-mbx-apikey:\s*[^\s,"']+/gi, 'x-mbx-apikey: [REDACTED]')
    .replace(/signature=[^&\s"']+/gi, 'signature=[REDACTED]')
    .replace(/("(api[_-]?key|secret|token|password|passphrase|authorization|signature)"\s*:\s*")[^"\\]*(?:\\.[^"\\]*)*"/gi, '$1[REDACTED]"')
    .replace(/(api[_-]?key|secret|token|password|passphrase|authorization)[=:]\s*[^\s&,"'}]+/gi, '$1=[REDACTED]')
    .slice(0, 300);
}

export function redact(value: unknown): string {
  const secretKey = /api.?key|secret|token|password|passphrase|authorization|signature|credential|private.?key/i;
  const walk = (input: unknown, depth: number): unknown => {
    if (depth > 6) return '[depth]';
    if (Array.isArray(input)) return input.slice(0, 20).map((v) => walk(v, depth + 1));
    if (isObject(input)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        out[k] = secretKey.test(k) ? '[REDACTED]' : walk(v, depth + 1);
      }
      return out;
    }
    if (typeof input === 'string') return scrubString(input);
    return input;
  };
  return scrubString(JSON.stringify(walk(value, 0)) ?? '[unserializable]');
}
