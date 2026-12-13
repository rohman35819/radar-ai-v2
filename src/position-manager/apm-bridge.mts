/**
 * Read-only bridge from an APM plan / protection state into the paper Trade Ledger.
 *
 * It does not modify APM, does not place orders and does not enable any live
 * path. Its only purpose is to give an APM position one durable, fenced ledger
 * identity with TP1/TP2/TP3 fractions and an explicit trailing-stop opt-in.
 * APM's policy-level `trailing` config is NOT an opt-in: trailing remains off
 * unless the caller supplies `trailing_stop_enabled: true` for a named strategy.
 */
import type { ApmPlan } from '../apm/contracts.mts';
import { isApmPlan } from '../apm/contracts.mts';
import type { ProtectionState } from '../protection/contracts.mts';
import type { PmConfig, PmExit, PmExitStage, PmPosition, PmProposal } from './contracts.mts';
import { buildExitForStage } from './exit-plan.mts';

export const PM_APM_NAMESPACE = 'apm';

/** Namespaced plan id keeps APM ledger keys distinct from paper-cycle and effect keys. */
export function pmPlanId(apmPlanId: string): string {
  if (typeof apmPlanId !== 'string' || !/^[A-Za-z0-9._:-]{1,96}$/.test(apmPlanId)) {
    throw new Error('PM_APM_PLAN_ID_INVALID');
  }
  return `${PM_APM_NAMESPACE}:${apmPlanId}`;
}

export interface ApmBridgeOptions {
  readonly strategy_id: string;
  readonly trailing_stop_enabled?: boolean;
  readonly now_ms?: number;
}

/** Convert an approved APM plan to a ledger proposal. Returns null when unsafe. */
export function proposalFromApmPlan(plan: ApmPlan, options: ApmBridgeOptions): PmProposal | null {
  if (!isApmPlan(plan) || !options || typeof options.strategy_id !== 'string'
    || !/^[a-z0-9._:-]{3,64}$/i.test(options.strategy_id)) return null;
  const legs = plan.tp_ladder;
  if (legs.length < 3) return null;
  const first = legs[0];
  const second = legs[1];
  const third = legs[2];
  if (!first || !second || !third) return null;
  if (!(first.r_multiple < second.r_multiple && second.r_multiple < third.r_multiple)) return null;
  if (![first, second, third].every((leg) => leg.fraction_of_original > 0)) return null;
  const sign = plan.side === 'LONG' ? 1 : -1;
  const price = (r: number): number => {
    const value = Math.round((plan.entry_reference_price + sign * r * plan.initial_risk) * 1e10) / 1e10;
    return value > 0 ? value : Number.NaN;
  };
  const tp1 = price(first.r_multiple);
  const tp2 = price(second.r_multiple);
  const tp3 = price(third.r_multiple);
  const stop = Math.round(plan.initial_stop_price * 1e10) / 1e10;
  if (![tp1, tp2, tp3, stop].every((value) => Number.isFinite(value) && value > 0)) return null;
  const ordered = plan.side === 'LONG'
    ? stop < plan.entry_reference_price && plan.entry_reference_price < tp1 && tp1 < tp2 && tp2 < tp3
    : stop > plan.entry_reference_price && plan.entry_reference_price > tp1 && tp1 > tp2 && tp2 > tp3;
  if (!ordered) return null;
  return {
    proposal_id: pmPlanId(plan.plan_id),
    decision: 'ACCEPTED',
    reasons: [],
    symbol: plan.symbol,
    side: plan.side,
    reference_price: plan.entry_reference_price,
    quantity: plan.planned_quantity,
    notional_usd: Math.round(plan.entry_reference_price * plan.planned_quantity * 1e8) / 1e8,
    stop_loss_price: stop,
    tp1_price: tp1,
    tp2_price: tp2,
    tp3_price: tp3,
    initial_risk: plan.initial_risk,
    trailing_stop_enabled: options.trailing_stop_enabled === true,
    strategy_id: options.strategy_id,
    provenance_ref: plan.provenance_ref,
    created_at: new Date(options.now_ms ?? Date.now()).toISOString(),
  };
}

const STAGES: readonly PmExitStage[] = ['TP1', 'TP2', 'TP3'];

/** Build the ledger event for one APM ladder leg at its own fraction of original size. */
export function exitFromApmLeg(
  position: PmPosition, legIndex: 0 | 1 | 2, markPrice: number,
  config: PmConfig, nowMs: number,
): PmExit | null {
  if (!position || position.status !== 'OPEN' || legIndex < 0 || legIndex > 2) return null;
  const stage = STAGES[legIndex];
  if (!stage || position.closed_stages.includes(stage)) return null;
  const fractions = [position.tp1_fraction, position.tp2_fraction, position.tp3_fraction];
  const fraction = fractions[legIndex];
  if (fraction === undefined || !(fraction > 0) || fraction > 1) return null;
  const quantity = Math.min(position.remaining_quantity,
    Math.round(position.entry_quantity * fraction * 1e12) / 1e12);
  if (!(quantity > 0)) return null;
  return buildExitForStage(position, stage, markPrice, quantity, config, nowMs, `${stage}_HIT_FROM_APM`);
}

/** Observable reason for the dashboard; never turns an unknown state into OK. */
export function apmStateReason(state: ProtectionState | string): string {
  switch (state) {
    case 'FIXED_PROTECTED': return 'PROTECTED';
    case 'RUNNER_ARMING': return 'RUNNER_ARMING';
    case 'RUNNER_ACTIVE': return 'TRAILING_ELIGIBLE';
    case 'FAILSAFE_MANAGEMENT': return 'DETERMINISTIC_RATCHET';
    case 'EXIT_PENDING_RECONCILIATION': return 'EXIT_PENDING_RECONCILIATION';
    case 'CLOSED_CONFIRMED': return 'CLOSED_CONFIRMED';
    case 'SAFE_MODE': return 'SAFE_MODE';
    case 'ENTRY_PENDING_PROTECTION': return 'ENTRY_PENDING_PROTECTION';
    default: return 'UNKNOWN_APM_STATE';
  }
}
