/**
 * Paper Position Manager ⇄ Trade Ledger contracts (Sesi 2 / Divisi 03).
 *
 * This module is additive and isolated: it does not change APM, Protection
 * Engine, the paper engine, any queue, or any live/exchange order path. Its
 * only effects are rows in the private `radar_pm` schema through fenced RPCs.
 * Every number is virtual. There is no credential and no order submission.
 */

export type PmSide = 'LONG' | 'SHORT';
export type PmExitStage = 'TP1' | 'TP2' | 'TP3' | 'SL';
export type PmPositionStatus = 'OPEN' | 'CLOSED_TP' | 'CLOSED_SL';
export type PmDecision = 'ACCEPTED' | 'REJECTED';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function positive(value: unknown): value is number { return finite(value) && (value as number) > 0; }
function text(value: unknown, max = 512): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}
function fraction(value: unknown): value is number { return finite(value) && (value as number) >= 0 && (value as number) <= 1; }

/** Virtual account invariants. Any live/permission flag fails the whole cycle closed. */
export interface PmAccount {
  readonly account_id: string;
  readonly starting_cash_usd: number;
  readonly cash_usd: number;
  readonly realized_pnl_usd: number;
  readonly fees_usd: number;
  readonly slippage_usd: number;
  readonly paper_only: boolean;
  readonly live_trading: boolean;
  readonly execute_trade: boolean;
  readonly withdraw: boolean;
  readonly autonomy_stage: number;
  readonly daily_budget_usd: number;
}

export function isPmAccount(value: unknown): value is PmAccount {
  if (!isObject(value)) return false;
  return text(value.account_id, 64) && positive(value.starting_cash_usd) && finite(value.cash_usd)
    && finite(value.realized_pnl_usd) && finite(value.fees_usd) && finite(value.slippage_usd)
    && value.paper_only === true && value.live_trading === false
    && value.execute_trade === false && value.withdraw === false
    && value.autonomy_stage === 1 && value.daily_budget_usd === 0;
}

/** One simulated position. `trailing_stop_enabled` is an explicit strategy opt-in. */
export interface PmPosition {
  readonly plan_id: string;
  readonly symbol: string;
  readonly side: PmSide;
  readonly strategy_id: string;
  readonly entry_price: number;
  readonly entry_quantity: number;
  readonly remaining_quantity: number;
  readonly entry_fee_usd: number;
  readonly initial_risk: number;
  readonly stop_loss_price: number;
  readonly tp1_price: number;
  readonly tp2_price: number;
  readonly tp3_price: number;
  readonly tp1_fraction: number;
  readonly tp2_fraction: number;
  readonly tp3_fraction: number;
  readonly trailing_stop_enabled: boolean;
  readonly trailing_stop_price: number;
  readonly status: PmPositionStatus;
  readonly closed_stages: readonly PmExitStage[];
  readonly provenance_ref: string;
  readonly opened_at: string;
}

export function isPmPosition(value: unknown): value is PmPosition {
  if (!isObject(value)) return false;
  if (!(text(value.plan_id, 128) && /^[A-Za-z0-9._:-]+$/.test(value.plan_id))) return false;
  if (!(text(value.symbol, 20) && /^[A-Z0-9]{5,20}$/.test(value.symbol))) return false;
  if (value.side !== 'LONG' && value.side !== 'SHORT') return false;
  if (!text(value.strategy_id, 64)) return false;
  if (![value.entry_price, value.entry_quantity, value.remaining_quantity, value.entry_fee_usd,
    value.initial_risk, value.stop_loss_price, value.tp1_price, value.tp2_price, value.tp3_price,
    value.trailing_stop_price].every(finite)) return false;
  if (!(positive(value.entry_price) && positive(value.entry_quantity) && positive(value.initial_risk)
    && positive(value.stop_loss_price) && positive(value.tp1_price) && positive(value.tp2_price)
    && positive(value.tp3_price))) return false;
  if (!fraction(value.tp1_fraction) || !fraction(value.tp2_fraction) || !fraction(value.tp3_fraction)) return false;
  const remaining = value.remaining_quantity;
  const original = value.entry_quantity;
  if (!finite(remaining) || !finite(original) || remaining < 0 || remaining > original + 1e-9) return false;
  if (value.trailing_stop_enabled !== true && value.trailing_stop_enabled !== false) return false;
  if (!(value.status === 'OPEN' || value.status === 'CLOSED_TP' || value.status === 'CLOSED_SL')) return false;
  if (!Array.isArray(value.closed_stages)
    || !value.closed_stages.every((s: unknown) => s === 'TP1' || s === 'TP2' || s === 'TP3' || s === 'SL')) return false;
  return text(value.provenance_ref) && text(value.opened_at, 40);
}

/** A staged partial/full exit prepared for an atomic ledger write. */
export interface PmExit {
  readonly event_id: string;
  readonly plan_id: string;
  readonly idempotency_key: string;
  readonly stage: PmExitStage;
  readonly symbol: string;
  readonly side: PmSide;
  readonly mark_price: number;
  readonly execution_price: number;
  readonly quantity: number;
  readonly fee_usd: number;
  readonly slippage_usd: number;
  readonly gross_pnl_usd: number;
  readonly net_pnl_usd: number;
  readonly closed_at: string;
  readonly provenance_ref: string;
  readonly strategy_id: string;
  readonly reason: string;
}

export interface PmProposal {
  readonly proposal_id: string;
  readonly decision: PmDecision;
  readonly reasons: readonly string[];
  readonly symbol: string;
  readonly side: PmSide;
  readonly reference_price: number;
  readonly quantity: number;
  readonly notional_usd: number;
  readonly stop_loss_price: number;
  readonly tp1_price: number;
  readonly tp2_price: number;
  readonly tp3_price: number;
  readonly initial_risk: number;
  readonly trailing_stop_enabled: boolean;
  readonly strategy_id: string;
  readonly provenance_ref: string;
  readonly created_at: string;
}

export interface PmTick {
  readonly symbol: string;
  readonly price: number;
  readonly observed_at_ms: number;
  readonly source: string;
}

export interface PmFence {
  readonly key: string;
  readonly worker: string;
  readonly token: number;
  readonly expires_at_ms: number;
}

export interface PmTrailingUpdate {
  readonly plan_id: string;
  readonly stop_price: number;
  readonly reason: string;
}

export interface PmDecisionResult {
  readonly exits: readonly PmExit[];
  readonly trailing: PmTrailingUpdate | null;
  readonly reasons: readonly string[];
}

export interface PmApplyResult {
  readonly status: 'applied' | 'duplicate' | 'rejected';
  readonly accepted: readonly string[];
  readonly duplicates: readonly string[];
  readonly rejected: readonly { readonly idempotency_key: string; readonly reason: string }[];
  readonly position: PmPosition | null;
}

export interface PmConfig {
  readonly worker_id: string;
  readonly lease_key: string;
  readonly lease_seconds: number;
  readonly fee_bps: number;
  readonly slippage_bps: number;
  readonly max_data_age_ms: number;
  readonly max_notional_usd: number;
  readonly trailing_activation_r: number;
  readonly trailing_step_r: number;
  readonly progress_decimals: number;
}

export const DEFAULT_PM_CONFIG: PmConfig = Object.freeze({
  worker_id: 'radar-pm-local',
  lease_key: 'radar-pm-cycle',
  lease_seconds: 60,
  fee_bps: 4,
  slippage_bps: 1,
  max_data_age_ms: 90_000,
  max_notional_usd: 1_000,
  trailing_activation_r: 1,
  trailing_step_r: 0.5,
  progress_decimals: 2,
});

export interface PmCycleReport {
  readonly ok: boolean;
  readonly cycle: number;
  readonly processed: readonly string[];
  readonly reasons: readonly string[];
  readonly positions: readonly PmPosition[];
}

export interface PmDashboardPosition {
  readonly plan_id: string;
  readonly symbol: string;
  readonly side: PmSide;
  readonly status: PmPositionStatus;
  readonly entry_price: number;
  readonly mark_price: number;
  readonly remaining_quantity: number;
  readonly stop_loss_price: number;
  readonly tp1_price: number;
  readonly tp2_price: number;
  readonly tp3_price: number;
  readonly progress_pct: readonly [number, number, number];
  readonly realized_pnl_usd: number;
  readonly unrealized_pnl_usd: number;
  readonly trailing_stop_enabled: boolean;
  readonly reason: string;
}

export interface PmDashboard {
  readonly account: PmAccount;
  readonly equity_usd: number;
  readonly positions: readonly PmDashboardPosition[];
  readonly events: readonly PmExit[];
  readonly reasons: readonly string[];
}

/** Narrow database contract. All mutations are fenced; all writes are atomic in SQL. */
export interface PmDb {
  readSafety(): Promise<PmAccount>;
  listOpenPositions(): Promise<readonly PmPosition[]>;
  getPosition(planId: string): Promise<PmPosition | null>;
  recordProposal(record: PmProposal): Promise<{ readonly status: 'recorded' | 'duplicate' | 'rejected'; readonly reason: string }>;
  openPosition(position: PmPosition, fence: PmFence): Promise<{ readonly status: 'opened' | 'duplicate' | 'rejected'; readonly reason: string }>;
  applyExits(planId: string, exits: readonly PmExit[], fence: PmFence): Promise<PmApplyResult>;
  setTrailingStop(planId: string, stopPrice: number, fence: PmFence): Promise<{ readonly status: 'updated' | 'unchanged' | 'rejected'; readonly reason: string }>;
  claim(key: string, worker: string, leaseSeconds: number, nowMs: number): Promise<PmFence | null>;
  renew(fence: PmFence, nowMs: number): Promise<boolean>;
  release(fence: PmFence): Promise<boolean>;
  listEvents(limit: number): Promise<readonly PmExit[]>;
  dashboard(marks: Readonly<Record<string, number>>): Promise<PmDashboard>;
}

export interface PmPriceSource {
  price(symbol: string): Promise<PmTick | null>;
}

export function isPmConfig(value: unknown): value is PmConfig {
  if (!isObject(value)) return false;
  return text(value.worker_id, 64) && text(value.lease_key, 64)
    && Number.isInteger(value.lease_seconds) && (value.lease_seconds as number) >= 15 && (value.lease_seconds as number) <= 300
    && finite(value.fee_bps) && (value.fee_bps as number) >= 0 && (value.fee_bps as number) <= 10
    && finite(value.slippage_bps) && (value.slippage_bps as number) >= 0 && (value.slippage_bps as number) <= 10
    && positive(value.max_data_age_ms) && positive(value.max_notional_usd)
    && finite(value.trailing_activation_r) && (value.trailing_activation_r as number) > 0
    && finite(value.trailing_step_r) && (value.trailing_step_r as number) > 0
    && positive(value.progress_decimals);
}
