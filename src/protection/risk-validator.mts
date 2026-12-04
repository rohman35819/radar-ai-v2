/**
 * Deterministic risk/policy validator. AI only proposes; this module decides.
 *
 * Every rejection is fail-closed: the caller must keep the last acknowledged
 * exchange protection and never cancel it optimistically.
 */
import type { ExitPolicyV1, PositionSnapshot, ProtectionIntent, ProtectionState } from './contracts.mts';
import { isPositionSnapshot } from './contracts.mts';
import { isOnStep, liquidationSafe, validateFilters } from './filters.mts';
import { APPROVED_FREE_PROVIDERS } from './exit-policy.mts';

export const ALLOWED_TRANSITIONS: Readonly<Record<ProtectionState, readonly ProtectionState[]>> = Object.freeze({
  ENTRY_PENDING_PROTECTION: ['FIXED_PROTECTED', 'SAFE_MODE', 'EXIT_PENDING_RECONCILIATION'],
  FIXED_PROTECTED: ['RUNNER_ARMING', 'FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION', 'SAFE_MODE'],
  RUNNER_ARMING: ['RUNNER_ACTIVE', 'FIXED_PROTECTED', 'FAILSAFE_MANAGEMENT', 'SAFE_MODE'],
  RUNNER_ACTIVE: ['FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION', 'SAFE_MODE'],
  FAILSAFE_MANAGEMENT: ['RUNNER_ARMING', 'EXIT_PENDING_RECONCILIATION', 'SAFE_MODE'],
  EXIT_PENDING_RECONCILIATION: ['CLOSED_CONFIRMED', 'SAFE_MODE', 'FAILSAFE_MANAGEMENT'],
  CLOSED_CONFIRMED: [],
  SAFE_MODE: ['ENTRY_PENDING_PROTECTION', 'FIXED_PROTECTED', 'FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION'],
});

export interface ValidationInput {
  readonly policy: ExitPolicyV1;
  readonly snapshot: PositionSnapshot;
  readonly intent: ProtectionIntent;
  readonly previous_stop: number | null;
  readonly actor: 'nexus' | 'watchdog' | 'system' | 'entry';
  readonly provider: string | null;
  readonly quota_available: boolean;
  readonly kill_switch: boolean;
  readonly now_ms: number;
  readonly state: ProtectionState;
  readonly target_state: ProtectionState | null;
  readonly filters: { readonly tick_size: number; readonly step_size: number; readonly min_quantity: number; readonly max_quantity: number; readonly min_notional: number };
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

const EPS = 1e-9;

/** Free-tier allowlist only. No paid provider is ever selected as fallback. */
export function isApprovedFreeProvider(provider: string | null, policy: ExitPolicyV1): boolean {
  if (provider === null || !provider) return false;
  return (APPROVED_FREE_PROVIDERS as readonly string[]).includes(provider)
    && (policy.fallback.provider_allowlist as readonly string[]).includes(provider);
}

export function canTransition(from: ProtectionState, to: ProtectionState): boolean {
  return (ALLOWED_TRANSITIONS[from] as readonly ProtectionState[]).includes(to);
}

export function validateProtectionChange(input: ValidationInput): ValidationResult {
  const reasons: string[] = [];
  const { policy, snapshot, intent } = input;

  if (input.kill_switch) reasons.push('KILL_SWITCH_ACTIVE');
  if (!isPositionSnapshot(snapshot)) reasons.push('INVALID_POSITION_SNAPSHOT');
  if (policy.symbol !== snapshot.symbol || policy.side !== snapshot.side
    || policy.position_mode !== snapshot.position_mode || policy.margin_mode !== snapshot.margin_mode) {
    reasons.push('POLICY_SNAPSHOT_MISMATCH');
  }
  const age = input.now_ms - Date.parse(snapshot.observed_at);
  if (!Number.isFinite(age) || age < -1000) reasons.push('INVALID_SNAPSHOT_TIMESTAMP');
  else if (age > policy.safety.max_data_age_ms) reasons.push('STALE_MARKET_DATA');
  if (snapshot.quantity <= 0) reasons.push('NO_REMAINING_POSITION');

  if (input.target_state !== null && input.target_state !== input.state
    && !canTransition(input.state, input.target_state)) {
    reasons.push(`INVALID_TRANSITION_${input.state}_TO_${input.target_state}`);
  }

  if (input.actor === 'nexus') {
    if (!input.quota_available) reasons.push('AI_QUOTA_EXHAUSTED');
    if (!isApprovedFreeProvider(input.provider, policy)) reasons.push('PAID_OR_UNAPPROVED_PROVIDER_BLOCKED');
  }

  const isStop = intent.role === 'stop_loss' || intent.role === 'runner_stop' || intent.role === 'trailing_stop';
  if (isStop) {
    const previous = input.previous_stop ?? policy.initial_stop_price;
    const initial = policy.initial_stop_price;
    if (policy.side === 'LONG') {
      if (intent.trigger_price < previous - EPS) reasons.push('LONG_STOP_MUST_NOT_FALL');
      if (intent.trigger_price < initial - EPS) reasons.push('INITIAL_RISK_WIDENED');
      // Locking profit above entry is allowed; widening the original downside is not.
      if (intent.trigger_price < policy.entry_reference_price
        && policy.entry_reference_price - intent.trigger_price > policy.initial_risk * (1 + policy.safety.liquidation_buffer_pct) + EPS) {
        reasons.push('MAX_LOSS_INVARIANT_VIOLATED');
      }
      if (intent.trigger_price >= snapshot.mark_price - policy.safety.liquidation_buffer_pct * snapshot.mark_price) {
        reasons.push('STOP_NOT_BELOW_MARK');
      }
    } else {
      if (intent.trigger_price > previous + EPS) reasons.push('SHORT_STOP_MUST_NOT_RISE');
      if (intent.trigger_price > initial + EPS) reasons.push('INITIAL_RISK_WIDENED');
      if (intent.trigger_price > policy.entry_reference_price
        && intent.trigger_price - policy.entry_reference_price > policy.initial_risk * (1 + policy.safety.liquidation_buffer_pct) + EPS) {
        reasons.push('MAX_LOSS_INVARIANT_VIOLATED');
      }
      if (intent.trigger_price <= snapshot.mark_price + policy.safety.liquidation_buffer_pct * snapshot.mark_price) {
        reasons.push('STOP_NOT_ABOVE_MARK');
      }
    }
    if (!isOnStep(intent.trigger_price, input.filters.tick_size)) reasons.push('STOP_TICK_ALIGNMENT');
    if (!liquidationSafe(policy, intent.trigger_price, snapshot)) reasons.push('LIQUIDATION_BUFFER_UNSAFE');
    if (intent.quantity < snapshot.quantity - EPS && !intent.close_position) {
      reasons.push('STOP_COVERAGE_INCOMPLETE');
    }
  }

  reasons.push(...validateFilters(intent, input.filters, snapshot, policy.safety.max_close_fraction));
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] };
}
