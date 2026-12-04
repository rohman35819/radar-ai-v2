/**
 * Autonomous Position Manager contracts (Divisi 03).
 *
 * APM coordinates many positions; every risk decision is still made by the
 * merged Protection Engine. These types only describe discovery, plans and
 * observable status. No live order path and no credential lives here.
 */
import type { PositionSnapshot, ProtectionState } from '../protection/contracts.mts';
import { isPositionSnapshot, positionKey } from '../protection/contracts.mts';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }

export type PositionOrigin = 'planned' | 'manual' | 'unknown';
export type ApmHealth = 'ok' | 'degraded' | 'unprotected' | 'halted';

export interface ApmTier {
  readonly r_multiple: number;
  readonly fraction_of_original: number;
}

export interface ApmPlan {
  readonly plan_id: string;
  readonly symbol: string;
  readonly side: 'LONG' | 'SHORT';
  readonly position_mode: 'one-way' | 'hedge';
  readonly margin_mode: 'isolated' | 'cross';
  readonly entry_reference_price: number;
  readonly initial_risk: number;
  readonly planned_quantity: number;
  readonly initial_stop_price: number;
  /** TP1/TP2/TP3 rungs; fractions are of ORIGINAL quantity. */
  readonly tp_ladder: readonly ApmTier[];
  readonly runner_fraction: number;
  readonly provider: string;
  readonly provenance_ref: string;
  readonly max_data_age_ms?: number;
  readonly ai_required_for_entry?: boolean;
}

export function isApmPlan(value: unknown): value is ApmPlan {
  if (!isObject(value) || typeof value.plan_id !== 'string' || !value.plan_id
    || typeof value.symbol !== 'string' || !value.symbol
    || (value.side !== 'LONG' && value.side !== 'SHORT')
    || (value.position_mode !== 'one-way' && value.position_mode !== 'hedge')
    || (value.margin_mode !== 'isolated' && value.margin_mode !== 'cross')
    || !finite(value.entry_reference_price) || value.entry_reference_price <= 0
    || !finite(value.initial_risk) || value.initial_risk <= 0
    || !finite(value.planned_quantity) || value.planned_quantity <= 0
    || !finite(value.initial_stop_price) || value.initial_stop_price <= 0
    || !Array.isArray(value.tp_ladder) || value.tp_ladder.length === 0
    || !finite(value.runner_fraction) || value.runner_fraction <= 0 || value.runner_fraction > 1
    || typeof value.provider !== 'string' || !value.provider
    || typeof value.provenance_ref !== 'string' || !value.provenance_ref) return false;
  const total = value.tp_ladder.reduce((sum: number, leg: unknown) => {
    if (!isObject(leg) || !finite(leg.r_multiple) || leg.r_multiple <= 0
      || !finite(leg.fraction_of_original) || leg.fraction_of_original <= 0
      || leg.fraction_of_original > 1) return Number.NaN;
    return sum + leg.fraction_of_original;
  }, 0);
  return Number.isFinite(total) && total + value.runner_fraction <= 1 + 1e-9;
}

export interface DiscoveredPosition {
  readonly position_key: string;
  readonly snapshot: PositionSnapshot;
  readonly origin: PositionOrigin;
  readonly plan_id: string | null;
  readonly observed_at: string;
  readonly issues: readonly string[];
}

export function isDiscoveredPosition(value: unknown): value is DiscoveredPosition {
  return isObject(value) && typeof value.position_key === 'string' && !!value.position_key
    && isPositionSnapshot(value.snapshot)
    && (value.origin === 'planned' || value.origin === 'manual' || value.origin === 'unknown')
    && (value.plan_id === null || (typeof value.plan_id === 'string' && !!value.plan_id))
    && typeof value.observed_at === 'string' && Array.isArray(value.issues)
    && value.issues.every((i: unknown) => typeof i === 'string');
}

export interface DiscoveryIssue {
  readonly symbol: string;
  readonly code: string;
  readonly detail: string;
}

export interface DiscoveryResult {
  readonly positions: readonly DiscoveredPosition[];
  readonly issues: readonly DiscoveryIssue[];
}

export interface ApmPositionStatus {
  readonly position_key: string;
  readonly origin: PositionOrigin;
  readonly state: ProtectionState | 'NOT_ADOPTED';
  readonly protected: boolean;
  readonly protected_quantity: number;
  readonly actual_quantity: number;
  readonly health: ApmHealth;
  readonly leased: boolean;
  readonly reasons: readonly string[];
  readonly last_tick_at: string;
  readonly audit_count: number;
}

export interface ApmCycleReport {
  readonly ok: boolean;
  readonly cycle: number;
  readonly processed: readonly string[];
  readonly reasons: readonly string[];
}

export function apmKey(symbol: string, side: 'LONG' | 'SHORT', mode: 'one-way' | 'hedge'): string {
  return positionKey(symbol, side, mode);
}
