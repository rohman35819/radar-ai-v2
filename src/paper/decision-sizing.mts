/**
 * Size an ACCEPTED ICT→Quant decision with the merged Risk Engine budget.
 *
 * The Quant trade plan carries geometry (entry/SL/TP1/TP2/TP3) but no position
 * size. The paper adapter requires notional_usd and quantity, so without this
 * bridge a real accepted decision can never enter the paper simulation. This
 * module is pure, offline and fail-closed: it never creates an order and never
 * weakens a validation threshold.
 */
import { evaluateRiskBudget } from '../quant/risk-budget.mts';
import { isOnStep, roundToStep } from '../protection/filters.mts';
import type { SymbolFilters } from '../protection/contracts.mts';
import { ictBiasToDirection } from './ict-direction.mts';
import type { PaperMvpConfig } from './mvp-config.mts';

export interface DecisionSizingOptions {
  readonly current_exposure?: number;
  readonly daily_loss_pct?: number;
  readonly consecutive_losses?: number;
  readonly max_consecutive_losses?: number;
  /** Optional canonical Binance PRICE_FILTER/LOT_SIZE/MIN_NOTIONAL filters. */
  readonly filters?: Pick<SymbolFilters, 'tick_size' | 'step_size' | 'min_quantity' | 'min_notional'>;
}

export type DecisionSizingResult =
  | { readonly ok: true; readonly decision: Record<string, unknown> }
  | { readonly ok: false; readonly reasons: readonly string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Enrich a decision with a risk-approved virtual size, or fail closed. */
export function sizeAcceptedDecision(
  decision: unknown,
  config: PaperMvpConfig,
  options: DecisionSizingOptions = {},
): DecisionSizingResult {
  if (!isRecord(decision)) return { ok: false, reasons: ['DECISION_NOT_OBJECT'] };
  if (decision.decision_status !== 'ACCEPTED') return { ok: false, reasons: ['DECISION_NOT_ACCEPTED'] };
  if (Array.isArray(decision.reason_codes) && decision.reason_codes.length > 0) {
    return { ok: false, reasons: ['DECISION_HAS_REJECTION_REASONS'] };
  }
  const plan = decision.trade_plan;
  if (!isRecord(plan)) return { ok: false, reasons: ['TRADE_PLAN_MISSING'] };
  const direction = ictBiasToDirection(decision.ict_bias) ?? ictBiasToDirection(plan.direction);
  if (!direction) return { ok: false, reasons: ['DIRECTION_INVALID'] };
  const entry = plan.reference_entry;
  const stop = plan.stop_loss;
  const targets = [plan.tp1, plan.tp2, plan.tp3];
  if (!finite(entry) || entry <= 0 || !finite(stop) || stop <= 0 || !targets.every((v) => finite(v) && (v as number) > 0)) {
    return { ok: false, reasons: ['TRADE_PLAN_PRICE_INVALID'] };
  }
  const geometryValid = direction === 'LONG'
    ? (stop as number) < entry && entry < (targets[0] as number)
      && (targets[0] as number) < (targets[1] as number) && (targets[1] as number) < (targets[2] as number)
    : (stop as number) > entry && entry > (targets[0] as number)
      && (targets[0] as number) > (targets[1] as number) && (targets[1] as number) > (targets[2] as number);
  if (!geometryValid) return { ok: false, reasons: ['TRADE_PLAN_GEOMETRY_INVALID'] };

  const filters = options.filters;
  if (filters !== undefined) {
    if (!finite(filters.tick_size) || filters.tick_size <= 0
      || !finite(filters.step_size) || filters.step_size <= 0
      || !finite(filters.min_quantity) || filters.min_quantity < 0
      || !finite(filters.min_notional) || filters.min_notional < 0) {
      return { ok: false, reasons: ['SYMBOL_FILTERS_INVALID'] };
    }
    const prices = [entry, stop as number, ...(targets as number[])];
    if (!prices.every((price) => isOnStep(price, filters.tick_size))) {
      return { ok: false, reasons: ['PRICE_TICK_ALIGNMENT'] };
    }
  }

  const riskDistance = direction === 'LONG' ? entry - (stop as number) : (stop as number) - entry;
  // Worst-case stop risk includes adverse entry/exit slippage and fees on both
  // sides. Keep this identical to the SQL admission formula in migration 0011.
  const feeRate = config.fee_bps_per_side / 10_000;
  const slippageRate = config.slippage_bps_per_side / 10_000;
  const roundTripCostPerUnit = (entry + (stop as number)) * (feeRate + slippageRate);
  const effectiveStopLossPct = (riskDistance + roundTripCostPerUnit) / entry;
  const budget = evaluateRiskBudget({
    equity: config.starting_equity_usd,
    risk_fraction_per_trade: config.max_risk_per_trade_pct / 100,
    stop_loss_pct: effectiveStopLossPct,
    entry_price: entry,
    max_exposure: config.max_exposure,
    current_exposure: options.current_exposure ?? 0,
    kill_switch: false,
    daily_loss_pct: options.daily_loss_pct ?? 0,
    max_daily_loss_pct: config.max_risk_per_trade_pct,
    consecutive_losses: options.consecutive_losses ?? 0,
    max_consecutive_losses: options.max_consecutive_losses ?? 3,
  });
  if (!budget.allow) return { ok: false, reasons: [...budget.reasons, 'RISK_BUDGET_DENIED'] };

  const notional = Math.floor(config.starting_equity_usd * budget.size_fraction * 100) / 100;
  let quantity = Math.floor((notional / entry) * 1e8) / 1e8;
  if (filters !== undefined) {
    quantity = roundToStep(quantity, filters.step_size, 'floor');
    if (!finite(quantity) || quantity <= 0) return { ok: false, reasons: ['QUANTITY_BELOW_STEP'] };
    if (quantity < filters.min_quantity) return { ok: false, reasons: ['QUANTITY_BELOW_MIN'] };
    if (quantity * entry < filters.min_notional) return { ok: false, reasons: ['NOTIONAL_BELOW_MIN'] };
  }
  if (!finite(notional) || notional <= 0 || !finite(quantity) || quantity <= 0) {
    return { ok: false, reasons: ['RISK_BUDGET_SIZE_INVALID'] };
  }
  if (quantity * entry > config.max_exposure * config.starting_equity_usd + 1e-6) {
    return { ok: false, reasons: ['NOTIONAL_EXPOSURE_EXCEEDED'] };
  }
  return { ok: true, decision: {
    ...decision,
    trade_plan: {
      ...plan, notional_usd: notional, quantity,
      stop_loss_pct: effectiveStopLossPct, gross_stop_loss_pct: riskDistance / entry,
      estimated_round_trip_cost_pct: roundTripCostPerUnit / entry,
      ...(filters !== undefined ? { applied_filters: {
        tick_size: filters.tick_size, step_size: filters.step_size,
        min_quantity: filters.min_quantity, min_notional: filters.min_notional,
      } } : {}),
    },
    risk_budget: { ...budget, engine: 'risk-budget-v1' },
  } };
}
