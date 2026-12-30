import { isOnStep } from '../protection/filters.mts';
import type { SymbolFilters } from '../protection/contracts.mts';
import { ictBiasToDirection } from './ict-direction.mts';

export type PaperSymbolFilters = Pick<SymbolFilters, 'tick_size' | 'step_size' | 'min_quantity' | 'min_notional'>;

/**
 * Adapter from the existing ICT → Quant → Proposal ledger to the paper MVP.
 *
 * Pure and fail-closed: an ACCEPTED decision with a validated trade_plan becomes
 * a paper proposal; REJECTED or malformed decisions never produce an order.
 * No database client, network call or exchange order path exists here.
 */

export interface PaperProposal {
  readonly symbol: string;
  readonly side: 'LONG' | 'SHORT';
  readonly direction: 'LONG' | 'SHORT';
  readonly composite_alpha_score: number;
  readonly as_of: string;
  readonly reference_price: number;
  readonly provenance_ref: string;
  readonly stop_loss_price: number;
  readonly tp1_price: number;
  readonly tp2_price: number;
  readonly tp3_price: number;
  readonly quantity: number;
  readonly notional_usd: number;
  readonly source_type: string;
  readonly real_signal: boolean;
  readonly marks: readonly { readonly price: number; readonly at: number }[];
  readonly applied_filters?: PaperSymbolFilters;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function isIso(value: unknown): value is string {
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export type NormalisedProposal =
  | { readonly ok: true; readonly proposal: PaperProposal }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * Fail-closed final check on the normalised proposal so tick/step/min-notional
 * validation performed upstream in decision sizing survives into paper state.
 * Applies to both native proposals and ICT→Quant accepted decisions.
 */
function applySymbolFilters(result: NormalisedProposal, filters?: PaperSymbolFilters): NormalisedProposal {
  if (!result.ok || filters === undefined) return result;
  if (!Number.isFinite(filters.tick_size) || filters.tick_size <= 0
    || !Number.isFinite(filters.step_size) || filters.step_size <= 0
    || !Number.isFinite(filters.min_quantity) || filters.min_quantity < 0
    || !Number.isFinite(filters.min_notional) || filters.min_notional < 0) {
    return { ok: false, reasons: ['SYMBOL_FILTERS_INVALID'] };
  }
  const p = result.proposal;
  const prices = [p.reference_price, p.stop_loss_price, p.tp1_price, p.tp2_price, p.tp3_price];
  if (!prices.every((price) => isOnStep(price, filters.tick_size))) {
    return { ok: false, reasons: ['PRICE_TICK_ALIGNMENT'] };
  }
  if (!isOnStep(p.quantity, filters.step_size)) {
    return { ok: false, reasons: ['QUANTITY_STEP_ALIGNMENT'] };
  }
  if (p.quantity < filters.min_quantity) return { ok: false, reasons: ['QUANTITY_BELOW_MIN'] };
  if (p.quantity * p.reference_price < filters.min_notional) {
    return { ok: false, reasons: ['NOTIONAL_BELOW_MIN'] };
  }
  return { ok: true, proposal: { ...p, applied_filters: filters } };
}

/**
 * Accepts either a native paper proposal or an exported
 * `nexus.quant_ict_quant_decisions` row. Only `decision_status = ACCEPTED`
 * with an empty reason_codes array can produce a paper proposal.
 */
export function normaliseProposalFile(value: unknown, filters?: PaperSymbolFilters): NormalisedProposal {
  return applySymbolFilters(normaliseProposalFileUnchecked(value), filters);
}

function normaliseProposalFileUnchecked(value: unknown): NormalisedProposal {
  if (!isRecord(value)) return { ok: false, reasons: ['PROPOSAL_NOT_OBJECT'] };
  if (!('decision_status' in value)) {
    const required = ['symbol', 'direction', 'as_of', 'reference_price', 'provenance_ref',
      'stop_loss_price', 'tp1_price', 'tp2_price', 'tp3_price', 'quantity', 'notional_usd'];
    const missing = required.filter((key) => value[key] === undefined);
    if (missing.length > 0) return { ok: false, reasons: [`NATIVE_PROPOSAL_INCOMPLETE:${missing.join(',')}`] };
    return { ok: true, proposal: {
      symbol: value.symbol as string, side: value.direction as 'LONG' | 'SHORT',
      direction: value.direction as 'LONG' | 'SHORT',
      composite_alpha_score: typeof value.composite_alpha_score === 'number' ? value.composite_alpha_score : 0,
      as_of: value.as_of as string, reference_price: value.reference_price as number,
      provenance_ref: value.provenance_ref as string,
      stop_loss_price: value.stop_loss_price as number, tp1_price: value.tp1_price as number,
      tp2_price: value.tp2_price as number, tp3_price: value.tp3_price as number,
      quantity: value.quantity as number, notional_usd: value.notional_usd as number,
      source_type: typeof value.source_type === 'string' ? value.source_type : 'PROPOSAL_FILE',
      real_signal: value.real_signal === true,
      marks: Array.isArray(value.marks) ? value.marks as PaperProposal['marks'] : [],
    } };
  }
  if (value.decision_status !== 'ACCEPTED') return { ok: false, reasons: ['ICT_QUANT_DECISION_NOT_ACCEPTED'] };
  if (!Array.isArray(value.reason_codes) || value.reason_codes.length !== 0) {
    return { ok: false, reasons: ['ICT_QUANT_REASON_CODES_MISSING_OR_NONEMPTY'] };
  }
  const plan = value.trade_plan;
  if (!isRecord(plan)) return { ok: false, reasons: ['TRADE_PLAN_MISSING'] };
  const direction = ictBiasToDirection(value.ict_bias);
  if (!direction) return { ok: false, reasons: ['ICT_BIAS_INVALID'] };
  for (const candidate of [plan.side, plan.direction]) {
    if (candidate !== undefined && candidate !== null
      && ictBiasToDirection(candidate) !== direction) {
      return { ok: false, reasons: ['TRADE_PLAN_DIRECTION_MISMATCH'] };
    }
  }
  const symbol = String(value.symbol ?? plan.symbol ?? '').toUpperCase();
  if (!/^[A-Z0-9]{5,20}$/.test(symbol)) return { ok: false, reasons: ['TRADE_PLAN_SYMBOL_INVALID'] };
  const prices = [plan.reference_entry, plan.stop_loss, plan.tp1, plan.tp2, plan.tp3];
  if (!prices.every(isNumber)) return { ok: false, reasons: ['TRADE_PLAN_PRICE_INVALID'] };
  const entry = prices[0] as number;
  const sl = prices[1] as number;
  const tp1 = prices[2] as number;
  const tp2 = prices[3] as number;
  const tp3 = prices[4] as number;
  const ordered = direction === 'LONG'
    ? sl < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3
    : sl > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3;
  if (!ordered) return { ok: false, reasons: ['TRADE_PLAN_GEOMETRY_INVALID'] };
  const safety: Record<string, unknown> | null = isRecord(value.quant_result)
    && isRecord(value.quant_result.safety) ? value.quant_result.safety : null;
  if (!safety || safety.orders_created !== false || safety.live_trading !== false
    || safety.withdrawal !== false) {
    return { ok: false, reasons: ['QUANT_SAFETY_CONTRACT_MISSING_OR_INVALID'] };
  }
  if (!isIso(value.ict_closed_candle_at) || Date.parse(value.ict_closed_candle_at) > Date.now()) {
    return { ok: false, reasons: ['ICT_CLOSED_CANDLE_TIMESTAMP_INVALID'] };
  }
  const asOf = value.ict_closed_candle_at;
  if (typeof value.idempotency_key !== 'string' || value.idempotency_key.length < 1
    || value.idempotency_key.length > 512) {
    return { ok: false, reasons: ['ICT_DECISION_IDEMPOTENCY_KEY_MISSING'] };
  }
  const provenanceRef = value.idempotency_key;
  const snapshot = isRecord(value.quant_result) && isRecord(value.quant_result.snapshot)
    ? value.quant_result.snapshot : null;
  const score = snapshot?.composite_alpha_score;
  if (typeof score !== 'number' || !Number.isFinite(score) || score === 0
    || Math.abs(score) > 1 || (direction === 'LONG' ? score < 0 : score > 0)) {
    return { ok: false, reasons: ['QUANT_COMPOSITE_SCORE_INVALID'] };
  }
  const notional = isNumber(plan.notional_usd) ? plan.notional_usd : Number.NaN;
  const quantity = isNumber(plan.quantity) ? plan.quantity : Number.NaN;
  if (!Number.isFinite(notional) || notional <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, reasons: ['TRADE_PLAN_SIZE_INVALID'] };
  }
  return { ok: true, proposal: {
    symbol, side: direction as 'LONG' | 'SHORT', direction: direction as 'LONG' | 'SHORT',
    composite_alpha_score: score, as_of: asOf, reference_price: entry,
    provenance_ref: provenanceRef, stop_loss_price: sl, tp1_price: tp1, tp2_price: tp2, tp3_price: tp3,
    quantity, notional_usd: notional,
    source_type: 'ICT_QUANT_ACCEPTED_DECISION', real_signal: true,
    marks: Array.isArray(value.marks) ? value.marks as PaperProposal['marks'] : [],
  } };
}
