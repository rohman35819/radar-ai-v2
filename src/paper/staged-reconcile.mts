/**
 * Reconcile the authoritative paper account state after staged partial exits.
 *
 * The existing PaperExecutionEngine owns a single full TP/SL exit, while the
 * staged ledger owns TP1/TP2/TP3 partial closes. Without this reconciliation
 * the durable account still reports an open position and zero realised PnL
 * after every staged leg closed, so a restarted worker would size the next
 * virtual trade from a stale balance. This module is additive, offline and
 * paper-only: it never touches an exchange, key or live order path.
 */
import type { PaperState, PaperPosition, PaperTradeLog } from '../quant/quantFeeder.ts';
import type { StagedExitEvent, StagedState } from './staged-exit.mts';

export interface StagedStateUpdate {
  readonly state: PaperState;
  readonly staged: StagedState;
  readonly events: readonly StagedExitEvent[];
  readonly equityUsd: number;
  readonly realisedPnlUsd: number;
  readonly lastEvaluatedAt: number;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function invalid(code: string): never {
  throw new Error(code);
}

/**
 * Return a new validated PaperState that reflects staged exits. Fail closed if
 * the staged plan cannot be matched to exactly one open engine position or if
 * any supplied account number is not finite.
 */
export function reconcileStagedPaperState(input: StagedStateUpdate): PaperState {
  const { state, staged, events, equityUsd, realisedPnlUsd, lastEvaluatedAt } = input;
  if (!state || state.paperOnly !== true || state.liveTrading !== false) invalid('STAGED_STATE_NOT_PAPER_ONLY');
  if (!staged || !staged.plan || !Array.isArray(state.openPositions)) invalid('STAGED_PLAN_INVALID');
  if (!finite(equityUsd) || equityUsd <= 0 || !finite(realisedPnlUsd) || !finite(lastEvaluatedAt)) {
    invalid('STAGED_ACCOUNT_NUMBERS_INVALID');
  }
  const matches = state.openPositions.filter((position) =>
    position.symbol === staged.plan.symbol && position.side === staged.plan.side
    && finite(position.entryPrice) && Math.abs(position.entryPrice - staged.plan.entry_price) < 1e-6);
  if (matches.length !== 1) invalid('STAGED_POSITION_NOT_UNIQUE');
  const position: PaperPosition = matches[0] as PaperPosition;
  if (!finite(position.quantity) || position.quantity <= 0 || !finite(position.marginUsd)) {
    invalid('STAGED_POSITION_INVALID');
  }
  const closedQuantity = events.reduce((sum, event) => {
    if (!event || !finite(event.quantity) || event.quantity <= 0 || !finite(event.net_pnl_usd)
      || !finite(event.execution_price) || !finite(event.fee_usd) || !finite(event.slippage_usd)) {
      invalid('STAGED_EVENT_INVALID');
    }
    return sum + event.quantity;
  }, 0);
  const remaining = staged.remaining_quantity;
  if (!finite(remaining) || remaining < -1e-12 || remaining > position.quantity + 1e-12
    || Math.abs((position.quantity - closedQuantity) - remaining) > 1e-6) {
    invalid('STAGED_QUANTITY_MISMATCH');
  }
  const stillOpen = remaining > 1e-12;
  const openPositions = stillOpen
    ? state.openPositions.map((candidate) => candidate === position ? {
      ...candidate,
      quantity: remaining,
      notionalUsd: remaining * candidate.entryPrice,
      marginUsd: candidate.marginUsd * (remaining / position.quantity),
    } : candidate)
    : state.openPositions.filter((candidate) => candidate !== position);

  const closedAt = Date.parse(staged.plan.opened_at);
  const logs: PaperTradeLog[] = events.map((event) => {
    const marginUsd = position.marginUsd * (event.quantity / position.quantity);
    return {
      id: event.event_id,
      symbol: event.symbol,
      timeframe: position.timeframe,
      side: event.side,
      entryPrice: staged.plan.entry_price,
      exitPrice: event.execution_price,
      marginUsd,
      pnlUsd: event.net_pnl_usd,
      pnlPctOnMargin: marginUsd > 0 ? (event.net_pnl_usd / marginUsd) * 100 : 0,
      reason: event.stage === 'SL' ? 'STOP_LOSS' : 'TAKE_PROFIT',
      openedAt: closedAt,
      closedAt: Date.parse(event.closed_at),
      score: position.score,
      quantity: event.quantity,
      leverage: position.leverage,
      notionalUsd: event.quantity * event.execution_price,
      referenceExitPrice: event.mark_price,
      grossPnlUsd: event.gross_pnl_usd,
      entryFeeUsd: position.entryFeeUsd * (event.quantity / position.quantity),
      entrySlippageUsd: position.entrySlippageUsd * (event.quantity / position.quantity),
      exitFeeUsd: event.fee_usd,
      feeUsd: event.fee_usd,
      slippageUsd: event.slippage_usd,
      exitSlippageUsd: event.slippage_usd,
    };
  });

  return {
    ...state,
    status: 'SCANNING',
    equityUsd,
    realisedPnlUsd,
    openPositions,
    log: [...state.log, ...logs].slice(-200),
    equityCurve: [...state.equityCurve, { timestamp: lastEvaluatedAt, equity: equityUsd }].slice(-5000),
    lastEvaluatedAt,
  };
}
