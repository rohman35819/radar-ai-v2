/**
 * Versioned exit policy, AI proposal shape and deterministic ratchet rules.
 *
 * AI proposals are advisory only: the risk validator decides whether a
 * proposal may be executed. The fallback policy is stored before entry and
 * runs without any AI provider when quota is exhausted.
 */
import type { ExitPolicyV1, PositionSnapshot, ProtectionState, Side, SymbolFilters } from './contracts.mts';
import { isExitPolicyV1 } from './contracts.mts';
import { quantizePrice, quantizeQuantity, rMultiple } from './filters.mts';

export const APPROVED_FREE_PROVIDERS = Object.freeze([
  'groq-free', 'gemini-free', 'openrouter-free', 'local-deterministic',
]);

export interface AiProposal {
  readonly proposal_id: string;
  readonly policy_id: string;
  readonly policy_version: 1;
  readonly actor: 'nexus';
  readonly observed_at: string;
  readonly target_state: ProtectionState;
  readonly stop_price: number | null;
  readonly target_r: number | null;
  readonly remaining_quantity: number | null;
  readonly provider: string;
  readonly rationale: string;
  /** Conditional scenario inputs, not price predictions or guarantees. */
  readonly trend_valid: boolean;
  readonly structure_valid: boolean;
  readonly liquidity_ok: boolean;
}

export interface BuildPolicyInput {
  readonly policy_id: string;
  readonly symbol: string;
  readonly side: Side;
  readonly position_mode: 'one-way' | 'hedge';
  readonly margin_mode: 'isolated' | 'cross';
  readonly entry_reference_price: number;
  readonly initial_risk: number;
  readonly planned_quantity: number;
  readonly initial_stop_price: number;
  readonly initial_target_r?: number;
  readonly first_tp_fraction?: number;
  readonly runner_fraction?: number;
  readonly trailing_mode?: 'exchange_native' | 'deterministic_worker';
  readonly fallback_mode?: 'deterministic_ratchet' | 'fixed_stop';
  readonly ratchet_step_r?: number;
  readonly max_holding_minutes?: number;
  readonly liquidation_buffer_pct?: number;
  readonly stress_slippage_bps?: number;
  readonly max_data_age_ms?: number;
  readonly ai_required_for_entry?: boolean;
  readonly created_at: string;
  readonly provenance_ref: string;
}

/** Build and validate a complete policy; throw on any malformed input. */
export function buildExitPolicyV1(input: BuildPolicyInput): ExitPolicyV1 {
  const targetR = input.initial_target_r ?? 3;
  const firstFraction = input.first_tp_fraction ?? 0.5;
  const runnerFraction = input.runner_fraction ?? 1 - firstFraction;
  const targetPrice = input.side === 'LONG'
    ? input.entry_reference_price + targetR * input.initial_risk
    : input.entry_reference_price - targetR * input.initial_risk;
  const policy: ExitPolicyV1 = {
    schema_version: 1,
    policy_id: input.policy_id,
    symbol: input.symbol,
    side: input.side,
    position_mode: input.position_mode,
    margin_mode: input.margin_mode,
    entry_reference_price: input.entry_reference_price,
    initial_risk: input.initial_risk,
    initial_stop_price: input.initial_stop_price,
    initial_target_r: targetR,
    planned_quantity: input.planned_quantity,
    ladder: [{ role: 'take_profit', r_multiple: targetR, fraction_of_original: firstFraction, trigger_price: targetPrice }],
    runner_fraction: runnerFraction,
    trailing: {
      mode: input.trailing_mode ?? 'exchange_native',
      activation_r: targetR,
      step_r: 1,
      distance_r: 1,
    },
    fallback: {
      mode: input.fallback_mode ?? 'deterministic_ratchet',
      ratchet_step_r: input.ratchet_step_r ?? 1.5,
      max_holding_minutes: input.max_holding_minutes ?? 1440,
      provider_allowlist: APPROVED_FREE_PROVIDERS,
    },
    safety: {
      liquidation_buffer_pct: input.liquidation_buffer_pct ?? 0.02,
      stress_slippage_bps: input.stress_slippage_bps ?? 30,
      max_data_age_ms: input.max_data_age_ms ?? 15000,
      max_close_fraction: 1,
    },
    ai_required_for_entry: input.ai_required_for_entry ?? true,
    created_at: input.created_at,
    provenance_ref: input.provenance_ref,
  };
  if (!isExitPolicyV1(policy)) throw new Error('INVALID_EXIT_POLICY');
  return policy;
}

/** Stop derived from the ACTUAL fill; never wider than the policy stop. */
export function initialStopForFill(policy: ExitPolicyV1, fillPrice: number, filters: SymbolFilters): number {
  if (policy.side === 'LONG') {
    const candidate = Math.max(policy.initial_stop_price, fillPrice - policy.initial_risk);
    return quantizePrice(candidate, filters);
  }
  const candidate = Math.min(policy.initial_stop_price, fillPrice + policy.initial_risk);
  return quantizePrice(candidate, filters);
}

export interface RunnerConditions {
  readonly trend_valid: boolean;
  readonly structure_valid: boolean;
  readonly liquidity_ok: boolean;
}

/** Runner extension is allowed only when every documented condition holds. */
export function runnerConditionsValid(policy: ExitPolicyV1, snapshot: PositionSnapshot, conditions: RunnerConditions): boolean {
  const r = rMultiple(policy, snapshot.mark_price);
  return Number.isFinite(r) && r >= policy.initial_target_r
    && conditions.trend_valid && conditions.structure_valid && conditions.liquidity_ok;
}

/**
 * Deterministic stop ratchet. Monotonic by construction:
 * LONG -> max(previous, candidate); SHORT -> min(previous, candidate).
 * Returns null when no ratchet is due, so the old acknowledged order remains.
 */
export function deterministicStop(
  policy: ExitPolicyV1,
  snapshot: PositionSnapshot,
  previousStop: number,
  extremePrice: number,
  mode: 'fallback' | 'trailing',
  filters: SymbolFilters,
): number | null {
  const r = rMultiple(policy, snapshot.mark_price);
  const activation = mode === 'fallback' ? 0 : policy.trailing.activation_r;
  if (!Number.isFinite(r) || r < activation) return null;
  const stepR = mode === 'fallback' ? policy.fallback.ratchet_step_r : policy.trailing.step_r;
  if (stepR <= 0) return null;

  const progression = policy.side === 'LONG'
    ? policy.entry_reference_price + (r - stepR) * policy.initial_risk
    : policy.entry_reference_price - (r - stepR) * policy.initial_risk;
  const distance = policy.trailing.distance_r;
  const follow = policy.side === 'LONG'
    ? extremePrice - distance * policy.initial_risk
    : extremePrice + distance * policy.initial_risk;
  const candidate = policy.side === 'LONG' ? Math.max(progression, follow) : Math.min(progression, follow);
  const quantized = quantizePrice(candidate, filters);
  if (!Number.isFinite(quantized)) return null;

  const floor = policy.initial_stop_price;
  if (policy.side === 'LONG') {
    const next = Math.max(floor, previousStop, quantized);
    return next > previousStop + filters.tick_size / 2 ? next : null;
  }
  const next = Math.min(floor, previousStop, quantized);
  return next < previousStop - filters.tick_size / 2 ? next : null;
}

/** Maximum added quantity for one reduce leg, capped by remaining size. */
export function legQuantity(policy: ExitPolicyV1, snapshot: PositionSnapshot, fraction: number, filters: SymbolFilters): number {
  const raw = Math.min(snapshot.quantity, policy.planned_quantity * fraction);
  const stepped = quantizeQuantity(raw, filters);
  return Math.min(Math.max(stepped, 0), snapshot.quantity);
}
