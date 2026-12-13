/**
 * Pure exit-plan and virtual-account math for the paper Position Manager.
 *
 * No network, no credentials, no database and no order path. Every decision is
 * derived from a persisted position plus one observed public price tick.
 * Trailing stops are emitted ONLY for positions whose strategy explicitly
 * opted in (`trailing_stop_enabled === true`).
 */
import { computeExecution } from '../paper/accounting.mts';
import type {
  PmAccount, PmConfig, PmDecisionResult, PmExit, PmExitStage, PmPosition,
  PmProposal, PmTick, PmTrailingUpdate,
} from './contracts.mts';
import { isPmAccount, isPmPosition } from './contracts.mts';

const EPS = 1e-9;
const round8 = (value: number): number => Math.round(value * 1e8) / 1e8;

/** TP legs are fractions of the ORIGINAL quantity; the remainder is the runner. */
export const DEFAULT_TP_FRACTIONS: readonly [number, number, number] = Object.freeze([0.25, 0.25, 0.25]);

function validText(value: unknown, max = 512): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Fail-closed safety: a single live/permission flag blocks the whole cycle. */
export function accountIsPaperOnly(account: PmAccount): boolean {
  return isPmAccount(account);
}

/**
 * Convert an accepted proposal into a persisted-position shape. Entry price is
 * the simulated adverse execution price from the shared accounting helper, so
 * ledger math and paper-engine fills use the same convention.
 */
export function planFromProposal(
  proposal: PmProposal,
  account: PmAccount,
  config: PmConfig,
  nowMs: number,
): { ok: true; position: PmPosition } | { ok: false; reasons: readonly string[] } {
  const reasons: string[] = [];
  if (!validText(proposal.proposal_id, 128) || !/^[A-Za-z0-9._:-]+$/.test(proposal.proposal_id)) reasons.push('PROPOSAL_ID_INVALID');
  if (!validText(proposal.symbol, 20) || !/^[A-Z0-9]{5,20}$/.test(proposal.symbol)) reasons.push('SYMBOL_INVALID');
  if (proposal.side !== 'LONG' && proposal.side !== 'SHORT') reasons.push('SIDE_INVALID');
  if (!validText(proposal.strategy_id, 64)) reasons.push('STRATEGY_INVALID');
  if (!validText(proposal.provenance_ref)) reasons.push('PROVENANCE_INVALID');
  if (proposal.decision !== 'ACCEPTED') reasons.push('PROPOSAL_NOT_ACCEPTED');
  const prices = [proposal.reference_price, proposal.stop_loss_price, proposal.tp1_price,
    proposal.tp2_price, proposal.tp3_price];
  if (!prices.every(positive)) reasons.push('PRICES_INVALID');
  if (!positive(proposal.quantity) || !positive(proposal.notional_usd) || !positive(proposal.initial_risk)) {
    reasons.push('SIZE_INVALID');
  }
  if (reasons.length > 0) return { ok: false, reasons };
  const entry = proposal.reference_price;
  const sl = proposal.stop_loss_price;
  const [tp1, tp2, tp3] = [proposal.tp1_price, proposal.tp2_price, proposal.tp3_price] as const;
  const ordered = proposal.side === 'LONG'
    ? sl < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3
    : sl > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3;
  if (!ordered) reasons.push('SL_TP_ORDER_INVALID');
  const expectedRisk = Math.abs(entry - sl);
  if (Math.abs(expectedRisk - proposal.initial_risk) > Math.max(1e-8, expectedRisk * 1e-6)) {
    reasons.push('RISK_FIELD_MISMATCH');
  }
  const entryCost = computeExecution(entry, proposal.quantity,
    proposal.side === 'LONG' ? 'ENTRY_LONG' : 'ENTRY_SHORT',
    config.fee_bps, config.slippage_bps, proposal.side);
  if (!entryCost) reasons.push('ENTRY_COST_INVALID');
  if (reasons.length > 0 || !entryCost) return { ok: false, reasons };
  const notional = round8(entryCost.execution_price * proposal.quantity);
  const cap = Math.min(config.max_notional_usd, round8(account.starting_cash_usd * 0.1));
  if (notional > cap + EPS) reasons.push('NOTIONAL_CAP_EXCEEDED');
  // The proposal sizes on the reference price; the fill includes up to 10 bps
  // adverse slippage, so allow that band plus rounding rather than rejecting a
  // correctly sized proposal for a harmless simulated execution difference.
  if (Math.abs(notional - proposal.notional_usd) > Math.max(0.01, notional * 0.0011)) {
    reasons.push('NOTIONAL_QUANTITY_MISMATCH');
  }
  if (expectedRisk * proposal.quantity > account.starting_cash_usd * 0.01 + EPS) reasons.push('RISK_LIMIT_EXCEEDED');
  const fractions = DEFAULT_TP_FRACTIONS;
  if (fractions.reduce((sum, f) => sum + f, 0) >= 1 - EPS) reasons.push('TP_FRACTIONS_INVALID');
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, position: {
    plan_id: proposal.proposal_id,
    symbol: proposal.symbol,
    side: proposal.side,
    strategy_id: proposal.strategy_id,
    entry_price: entryCost.execution_price,
    entry_quantity: proposal.quantity,
    remaining_quantity: proposal.quantity,
    entry_fee_usd: entryCost.fee_usd,
    initial_risk: proposal.initial_risk,
    stop_loss_price: sl,
    tp1_price: tp1,
    tp2_price: tp2,
    tp3_price: tp3,
    tp1_fraction: fractions[0],
    tp2_fraction: fractions[1],
    tp3_fraction: fractions[2],
    trailing_stop_enabled: proposal.trailing_stop_enabled,
    trailing_stop_price: sl,
    status: 'OPEN',
    closed_stages: [],
    provenance_ref: proposal.provenance_ref,
    opened_at: new Date(nowMs).toISOString(),
  } };
}

function hitTakeProfit(plan: PmPosition, level: number, price: number): boolean {
  return plan.side === 'LONG' ? price >= level : price <= level;
}
function hitStopLoss(plan: PmPosition, level: number, price: number): boolean {
  return plan.side === 'LONG' ? price <= level : price >= level;
}

function makeExit(
  plan: PmPosition, stage: PmExitStage, markPrice: number, quantity: number,
  config: PmConfig, nowMs: number, reason: string,
): PmExit {
  const cost = computeExecution(markPrice, quantity, 'EXIT', config.fee_bps, config.slippage_bps, plan.side);
  if (!cost) throw new Error('PM_EXIT_COST_INVALID');
  const sign = plan.side === 'LONG' ? 1 : -1;
  const gross = round8((cost.execution_price - plan.entry_price) * quantity * sign);
  const entryFeeShare = round8(plan.entry_fee_usd * (quantity / plan.entry_quantity));
  const idempotencyKey = `${plan.plan_id}:${stage}`;
  return {
    event_id: idempotencyKey,
    plan_id: plan.plan_id,
    idempotency_key: idempotencyKey,
    stage,
    symbol: plan.symbol,
    side: plan.side,
    mark_price: markPrice,
    execution_price: cost.execution_price,
    quantity,
    fee_usd: cost.fee_usd,
    slippage_usd: cost.slippage_usd,
    gross_pnl_usd: gross,
    net_pnl_usd: round8(gross - cost.fee_usd - entryFeeShare),
    closed_at: new Date(nowMs).toISOString(),
    provenance_ref: plan.provenance_ref,
    strategy_id: plan.strategy_id,
    reason,
  };
}

/** Explicitly build one ledger exit for a stage (used by the APM bridge). */
export function buildExitForStage(
  plan: PmPosition, stage: PmExitStage, markPrice: number, quantity: number,
  config: PmConfig, nowMs: number, reason: string,
): PmExit {
  return makeExit(plan, stage, markPrice, quantity, config, nowMs, reason);
}

/** Deterministic decision for one public price tick. Never mutates the plan. */
export function evaluatePlan(
  plan: PmPosition, tick: PmTick, config: PmConfig, nowMs: number,
): PmDecisionResult {
  if (!isPmPosition(plan)) return { exits: [], trailing: null, reasons: ['POSITION_INVALID'] };
  if (plan.status !== 'OPEN') return { exits: [], trailing: null, reasons: ['POSITION_CLOSED'] };
  if (tick.symbol !== plan.symbol) return { exits: [], trailing: null, reasons: ['TICK_SYMBOL_MISMATCH'] };
  if (!positive(tick.price) || !Number.isFinite(tick.observed_at_ms) || tick.observed_at_ms <= 0) {
    return { exits: [], trailing: null, reasons: ['TICK_INVALID'] };
  }
  if (nowMs - tick.observed_at_ms > config.max_data_age_ms || tick.observed_at_ms > nowMs + EPS) {
    return { exits: [], trailing: null, reasons: ['TICK_STALE'] };
  }
  if (plan.remaining_quantity <= EPS) return { exits: [], trailing: null, reasons: ['NO_REMAINING_QUANTITY'] };

  const mark = tick.price;
  // A stop-loss tick is authoritative. We do not book TP fills on a tick that
  // also breaches the stop: worst-case execution is the safe virtual outcome.
  if (hitStopLoss(plan, plan.stop_loss_price, mark)) {
    return {
      exits: [makeExit(plan, 'SL', mark, plan.remaining_quantity, config, nowMs, 'STOP_LOSS_HIT')],
      trailing: null,
      reasons: ['STOP_LOSS_HIT'],
    };
  }

  const exits: PmExit[] = [];
  const levels: readonly { readonly stage: PmExitStage; readonly price: number; readonly fraction: number }[] = [
    { stage: 'TP1', price: plan.tp1_price, fraction: plan.tp1_fraction },
    { stage: 'TP2', price: plan.tp2_price, fraction: plan.tp2_fraction },
    { stage: 'TP3', price: plan.tp3_price, fraction: plan.tp3_fraction },
  ];
  let remaining = plan.remaining_quantity;
  for (const level of levels) {
    if (remaining <= EPS || plan.closed_stages.includes(level.stage)) continue;
    if (!hitTakeProfit(plan, level.price, mark)) continue;
    const quantity = Math.min(remaining, round8(plan.entry_quantity * level.fraction));
    if (quantity <= EPS) continue;
    exits.push(makeExit(plan, level.stage, mark, quantity, config, nowMs, `${level.stage}_HIT`));
    remaining = round8(remaining - quantity);
  }
  if (exits.length > 0) return { exits, trailing: null, reasons: exits.map((event) => `${event.stage}_HIT`) };

  let trailing: PmTrailingUpdate | null = null;
  if (plan.trailing_stop_enabled) {
    const sign = plan.side === 'LONG' ? 1 : -1;
    const advance = (mark - plan.entry_price) * sign;
    if (advance >= config.trailing_activation_r * plan.initial_risk - EPS) {
      const candidate = round8(mark - sign * config.trailing_step_r * plan.initial_risk);
      const ratcheted = plan.side === 'LONG'
        ? Math.max(plan.trailing_stop_price, candidate)
        : Math.min(plan.trailing_stop_price, candidate);
      const improves = plan.side === 'LONG'
        ? ratcheted > plan.trailing_stop_price + EPS
        : ratcheted < plan.trailing_stop_price - EPS;
      const stillProtects = plan.side === 'LONG' ? ratcheted < mark : ratcheted > mark;
      if (improves && stillProtects) {
        trailing = { plan_id: plan.plan_id, stop_price: ratcheted, reason: 'TRAILING_RATCHET' };
      }
    }
  }
  return { exits: [], trailing, reasons: [] };
}

/** Unrealized PnL uses a simulated adverse exit from the current mark. */
export function unrealizedPnl(plan: PmPosition, mark: number, config: PmConfig): number {
  if (!isPmPosition(plan) || plan.status !== 'OPEN' || !positive(mark)) return 0;
  const cost = computeExecution(mark, plan.remaining_quantity, 'EXIT', config.fee_bps, config.slippage_bps, plan.side);
  if (!cost) return 0;
  const sign = plan.side === 'LONG' ? 1 : -1;
  const gross = (cost.execution_price - plan.entry_price) * plan.remaining_quantity * sign;
  const entryFeeShare = plan.entry_fee_usd * (plan.remaining_quantity / plan.entry_quantity);
  return round8(gross - cost.fee_usd - entryFeeShare);
}

/** Percentage of each TP target covered by the mark (0..100). */
export function progressPct(plan: PmPosition, mark: number, decimals: number): readonly [number, number, number] {
  const sign = plan.side === 'LONG' ? 1 : -1;
  const covered = (mark - plan.entry_price) * sign;
  const factor = 10 ** Math.max(0, Math.trunc(decimals));
  const pct = (target: number): number => {
    const needed = (target - plan.entry_price) * sign;
    if (!(needed > 0)) return 0;
    return Math.round(Math.min(1, Math.max(0, covered / needed)) * 100 * factor) / factor;
  };
  return [pct(plan.tp1_price), pct(plan.tp2_price), pct(plan.tp3_price)];
}
