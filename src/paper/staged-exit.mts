/**
 * Additive staged-exit layer for the paper MVP.
 *
 * The existing PaperExecutionEngine owns a single full TP/SL exit. This module
 * adds validated TP1/TP2/TP3 partial closes and a stop-loss on the remainder
 * without changing the engine or any live order path. Cost math is delegated to
 * `computeExecution` from the existing accounting module. No network, no keys.
 */
import { computeExecution } from './accounting.mts';
import type { PaperFs } from './durable-store.mts';
import type { PaperMvpConfig } from './mvp-config.mts';

export type ExitStage = 'TP1' | 'TP2' | 'TP3' | 'SL';

export interface StagedPlan {
  readonly id: string;
  readonly symbol: string;
  readonly side: 'LONG' | 'SHORT';
  readonly entry_price: number;
  readonly entry_quantity: number;
  readonly entry_fee_usd: number;
  readonly notional_usd: number;
  readonly stop_loss_price: number;
  readonly tp1_price: number;
  readonly tp2_price: number;
  readonly tp3_price: number;
  readonly opened_at: string;
  readonly provenance_ref: string;
}

export interface StagedExitEvent {
  readonly event_id: string;
  readonly plan_id: string;
  readonly stage: ExitStage;
  readonly symbol: string;
  readonly side: 'LONG' | 'SHORT';
  readonly mark_price: number;
  readonly execution_price: number;
  readonly quantity: number;
  readonly fee_usd: number;
  readonly slippage_usd: number;
  readonly gross_pnl_usd: number;
  readonly net_pnl_usd: number;
  readonly closed_at: string;
  readonly provenance_ref: string;
}

export interface StagedState {
  readonly plan: StagedPlan;
  readonly remaining_quantity: number;
  readonly closed_stages: readonly ExitStage[];
  readonly status: 'OPEN' | 'CLOSED_TP' | 'CLOSED_SL';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function isIso(value: unknown): value is string {
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}

/** Validate the proposal's SL/TP ladder and risk before any virtual order exists. */
export function validateProposalLevels(
  input: unknown,
  config: PaperMvpConfig,
): { ok: true; plan: Omit<StagedPlan, 'id' | 'opened_at'> } | { ok: false; reasons: readonly string[] } {
  const reasons: string[] = [];
  const value = input as Record<string, unknown> | null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reasons: ['PROPOSAL_NOT_OBJECT'] };
  const { symbol, side, reference_price, stop_loss_price, tp1_price, tp2_price, tp3_price, quantity, notional_usd, provenance_ref } = value;
  const entry_price = value.entry_price ?? reference_price;
  if (typeof symbol !== 'string' || !/^[A-Z0-9]{5,20}$/.test(symbol)) reasons.push('SYMBOL_INVALID');
  if (side !== 'LONG' && side !== 'SHORT') reasons.push('SIDE_INVALID');
  const prices = [entry_price, stop_loss_price, tp1_price, tp2_price, tp3_price];
  if (!prices.every(isFiniteNumber) || !prices.every((price) => price > 0)) reasons.push('PRICES_INVALID');
  if (!isFiniteNumber(quantity) || quantity <= 0 || !isFiniteNumber(notional_usd) || notional_usd <= 0) reasons.push('SIZE_INVALID');
  if (typeof provenance_ref !== 'string' || provenance_ref.length < 1 || provenance_ref.length > 512) reasons.push('PROVENANCE_INVALID');
  if (reasons.length > 0) return { ok: false, reasons };
  const entry = prices[0] as number;
  const sl = prices[1] as number;
  const tp1 = prices[2] as number;
  const tp2 = prices[3] as number;
  const tp3 = prices[4] as number;
  const ordered = side === 'LONG' ? sl < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3
    : sl > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3;
  if (!ordered) reasons.push('SL_TP_ORDER_INVALID');
  const riskPerUnit = Math.abs(entry - sl);
  const roundTripCostPerUnit = (entry + sl)
    * (config.fee_bps_per_side + config.slippage_bps_per_side) / 10_000;
  const riskUsd = (riskPerUnit + roundTripCostPerUnit) * (quantity as number);
  // Risk budget is a percentage of virtual equity, independent of the separate notional cap.
  const maxRiskUsd = config.starting_equity_usd * (config.max_risk_per_trade_pct / 100);
  if (!isFiniteNumber(riskUsd) || riskUsd <= 0 || riskUsd > maxRiskUsd + 1e-9) reasons.push('RISK_LIMIT_EXCEEDED');
  const rewardPerUnit = Math.abs((tp1 as number) - entry);
  if (rewardPerUnit / riskPerUnit < 0.5) reasons.push('TP1_REWARD_TOO_SMALL');
  const cap = config.starting_equity_usd * config.max_exposure;
  if ((notional_usd as number) > cap + 1e-9) reasons.push('NOTIONAL_CAP_EXCEEDED');
  const expectedNotional = (quantity as number) * entry;
  if (Math.abs(expectedNotional - (notional_usd as number)) > Math.max(0.01, expectedNotional * 1e-6)) {
    reasons.push('NOTIONAL_QUANTITY_MISMATCH');
  }
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, plan: {
    symbol: symbol as string, side: side as 'LONG' | 'SHORT', entry_price: entry,
    entry_quantity: quantity as number, entry_fee_usd: 0, notional_usd: notional_usd as number,
    stop_loss_price: sl, tp1_price: tp1, tp2_price: tp2, tp3_price: tp3,
    provenance_ref: provenance_ref as string,
  } };
}

function isPlan(value: unknown): value is StagedPlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return typeof p.id === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(p.id)
    && typeof p.symbol === 'string' && /^[A-Z0-9]{5,20}$/.test(p.symbol)
    && (p.side === 'LONG' || p.side === 'SHORT')
    && [p.entry_price, p.entry_quantity, p.entry_fee_usd, p.notional_usd, p.stop_loss_price,
      p.tp1_price, p.tp2_price, p.tp3_price].every(isFiniteNumber)
    && isIso(p.opened_at) && typeof p.provenance_ref === 'string' && p.provenance_ref.length <= 512;
}

function isEvent(value: unknown): value is StagedExitEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  return typeof e.event_id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(e.event_id)
    && typeof e.plan_id === 'string' && ['TP1', 'TP2', 'TP3', 'SL'].includes(String(e.stage))
    && typeof e.symbol === 'string' && (e.side === 'LONG' || e.side === 'SHORT')
    && [e.mark_price, e.execution_price, e.quantity, e.fee_usd, e.slippage_usd,
      e.gross_pnl_usd, e.net_pnl_usd].every(isFiniteNumber)
    && isIso(e.closed_at) && typeof e.provenance_ref === 'string';
}

export interface StagedExitLedger {
  /** Explicitly reload durable state/events after a process restart. */
  recover(): Promise<StagedState | null>;
  open(plan: StagedPlan): Promise<{ duplicate: boolean }>;
  applyMark(markPrice: number, nowMs: number, provenanceRef?: string): Promise<readonly StagedExitEvent[]>;
  getState(): StagedState | null;
  getEvents(): readonly StagedExitEvent[];
}

/** Reusable, restart-safe local ledger. Production path is the additive SQL RPC. */
export function createStagedExitLedger(options: {
  readonly dir: string;
  readonly fs: PaperFs;
  readonly config: PaperMvpConfig;
  readonly now?: () => string;
}): StagedExitLedger {
  const dir = String(options.dir || '').trim().replace(/\/+$/, '');
  if (!dir || !/^\/|^[A-Za-z]:[\\/]/.test(dir)) throw new Error('PAPER_STAGED_INVALID_DIR');
  const fs = options.fs;
  if (!fs || typeof fs.readFile !== 'function' || typeof fs.writeFile !== 'function'
    || typeof fs.rename !== 'function' || typeof fs.mkdir !== 'function') throw new Error('PAPER_STAGED_INVALID_FS');
  const config = options.config;
  const now = options.now ?? (() => new Date().toISOString());
  const statePath = `${dir}/paper-staged-state.json`;
  const eventsPath = `${dir}/paper-staged-events.json`;
  let cachedState: StagedState | null = null;
  let cachedEvents: StagedExitEvent[] | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let tempCounter = 0;
  const serialize = async <T,>(work: () => Promise<T>): Promise<T> => {
    const result = chain.then(work);
    chain = result.catch(() => undefined);
    return result;
  };
  const read = async (path: string): Promise<unknown | null> => {
    let text: string;
    try { text = await fs.readFile(path); } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return null;
      throw new Error('PAPER_STAGED_READ_FAILED');
    }
    try { return JSON.parse(text); } catch { throw new Error('PAPER_STAGED_CORRUPT'); }
  };
  const write = async (path: string, value: unknown): Promise<void> => {
    const payload = `${JSON.stringify(value, null, 2)}\n`;
    const temp = `${path}.${(tempCounter += 1)}.tmp`;
    try { await fs.writeFile(temp, payload); await fs.rename(temp, path); }
    catch { throw new Error('PAPER_STAGED_WRITE_FAILED'); }
  };
  const loadState = async (): Promise<StagedState | null> => {
    if (cachedState) return cachedState;
    const value = await read(statePath);
    if (value === null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('PAPER_STAGED_CORRUPT');
    const row = value as Record<string, unknown>;
    if (!isPlan(row.plan) || !isFiniteNumber(row.remaining_quantity) || row.remaining_quantity < 0
      || !Array.isArray(row.closed_stages) || !row.closed_stages.every((s) => ['TP1', 'TP2', 'TP3', 'SL'].includes(String(s)))
      || !['OPEN', 'CLOSED_TP', 'CLOSED_SL'].includes(String(row.status))) throw new Error('PAPER_STAGED_CORRUPT');
    cachedState = row as unknown as StagedState;
    return cachedState;
  };
  const loadEvents = async (): Promise<StagedExitEvent[]> => {
    if (cachedEvents) return cachedEvents;
    const value = await read(eventsPath);
    if (value === null) return [];
    if (!Array.isArray(value) || value.length > 500 || !value.every(isEvent)) throw new Error('PAPER_STAGED_CORRUPT');
    cachedEvents = [...value] as StagedExitEvent[];
    return cachedEvents;
  };

  return {
    recover: async () => loadState(),
    getState: () => cachedState,
    getEvents: () => cachedEvents ? [...cachedEvents] : [],
    open: (plan) => serialize(async () => {
      if (!isPlan(plan)) throw new Error('PAPER_STAGED_PLAN_INVALID');
      const existing = await loadState();
      if (existing) {
        if (existing.plan.id !== plan.id) throw new Error('PAPER_STAGED_PLAN_CONFLICT');
        return { duplicate: true };
      }
      if (!isFiniteNumber(plan.entry_quantity) || plan.entry_quantity <= 0) throw new Error('PAPER_STAGED_PLAN_INVALID');
      await fs.mkdir(dir).catch(() => undefined);
      await write(statePath, {
        plan, remaining_quantity: plan.entry_quantity, closed_stages: [], status: 'OPEN',
      } satisfies StagedState);
      cachedState = { plan, remaining_quantity: plan.entry_quantity, closed_stages: [], status: 'OPEN' };
      await write(eventsPath, []);
      cachedEvents = [];
      return { duplicate: false };
    }),
    applyMark: (markPrice, nowMs, provenanceRef) => serialize(async () => {
      const state = await loadState();
      if (!state || state.status !== 'OPEN') return [];
      if (!isFiniteNumber(markPrice) || markPrice <= 0 || !isFiniteNumber(nowMs) || nowMs <= 0) {
        throw new Error('PAPER_STAGED_MARK_INVALID');
      }
      const events = await loadEvents();
      const emitted: StagedExitEvent[] = [];
      const levels: readonly { id: ExitStage; price: number; fraction: number }[] = [
        { id: 'TP1', price: state.plan.tp1_price, fraction: config.take_profit[0].close_fraction },
        { id: 'TP2', price: state.plan.tp2_price, fraction: config.take_profit[1].close_fraction },
        { id: 'TP3', price: state.plan.tp3_price, fraction: config.take_profit[2].close_fraction },
      ];
      const sign = state.plan.side === 'LONG' ? 1 : -1;
      const hitTakeProfit = (price: number): boolean => sign > 0 ? markPrice >= price : markPrice <= price;
      const hitStopLoss = (price: number): boolean => sign > 0 ? markPrice <= price : markPrice >= price;
      let remaining = state.remaining_quantity;
      let status: StagedState['status'] = 'OPEN';
      for (const level of levels) {
        if (state.closed_stages.includes(level.id) || remaining <= 1e-12 || !hitTakeProfit(level.price)) continue;
        const quantity = Math.min(remaining, state.plan.entry_quantity * level.fraction);
        const cost = computeExecution(markPrice, quantity, 'EXIT', config.fee_bps_per_side,
          config.slippage_bps_per_side, state.plan.side);
        if (!cost) throw new Error('PAPER_STAGED_COST_INVALID');
        const gross = (cost.execution_price - state.plan.entry_price) * quantity * sign;
        const entryFeeShare = state.plan.entry_fee_usd * (quantity / state.plan.entry_quantity);
        emitted.push({
          event_id: `${state.plan.id}:${level.id}`, plan_id: state.plan.id, stage: level.id,
          symbol: state.plan.symbol, side: state.plan.side, mark_price: markPrice,
          execution_price: cost.execution_price, quantity,
          fee_usd: cost.fee_usd, slippage_usd: cost.slippage_usd,
          gross_pnl_usd: Math.round(gross * 1e8) / 1e8,
          net_pnl_usd: Math.round((gross - cost.fee_usd - entryFeeShare) * 1e8) / 1e8,
          closed_at: new Date(nowMs).toISOString(),
          provenance_ref: provenanceRef ?? state.plan.provenance_ref,
        });
        remaining = Math.round((remaining - quantity) * 1e12) / 1e12;
        if (remaining <= 1e-12) status = 'CLOSED_TP';
      }
      if (status === 'OPEN' && remaining > 1e-12 && hitStopLoss(state.plan.stop_loss_price)) {
        const cost = computeExecution(markPrice, remaining, 'EXIT', config.fee_bps_per_side,
          config.slippage_bps_per_side, state.plan.side);
        if (!cost) throw new Error('PAPER_STAGED_COST_INVALID');
        const gross = (cost.execution_price - state.plan.entry_price) * remaining * sign;
        const entryFeeShare = state.plan.entry_fee_usd * (remaining / state.plan.entry_quantity);
        emitted.push({
          event_id: `${state.plan.id}:SL`, plan_id: state.plan.id, stage: 'SL',
          symbol: state.plan.symbol, side: state.plan.side, mark_price: markPrice,
          execution_price: cost.execution_price, quantity: remaining,
          fee_usd: cost.fee_usd, slippage_usd: cost.slippage_usd,
          gross_pnl_usd: Math.round(gross * 1e8) / 1e8,
          net_pnl_usd: Math.round((gross - cost.fee_usd - entryFeeShare) * 1e8) / 1e8,
          closed_at: new Date(nowMs).toISOString(),
          provenance_ref: provenanceRef ?? state.plan.provenance_ref,
        });
        remaining = 0;
        status = 'CLOSED_SL';
      }
      if (emitted.length === 0) return [];
      const next: StagedState = {
        plan: state.plan, remaining_quantity: remaining,
        closed_stages: [...state.closed_stages, ...emitted.map((event) => event.stage)], status,
      };
      await write(statePath, next);
      cachedState = next;
      const all = [...events, ...emitted];
      await write(eventsPath, all);
      cachedEvents = all;
      return emitted;
    }),
  };
}
