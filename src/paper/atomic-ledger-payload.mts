/**
 * Canonical, side-effect-free mapping from engine fills to the private
 * nexus_commit_paper_cycle RPC contract. Does not call Supabase.
 */
import type { PaperState } from '../quant/quantFeeder.ts';
import type { PaperCycleSignal } from './task-runner.mts';
import type { PaperFill } from './durable-store.mts';

export interface AtomicPaperPayloadInput {
  readonly task_id: string;
  readonly source_task_id: string;
  readonly signal: PaperCycleSignal;
  readonly fill: PaperFill;
  readonly state: PaperState;
  readonly fee_bps: number;
  readonly slippage_bps: number;
  readonly starting_cash_usd?: number;
}

export interface AtomicPaperPayload {
  readonly p_task_id: string;
  readonly p_intent: Record<string, unknown>;
  readonly p_fill: Record<string, unknown>;
  readonly p_state: PaperState;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function round(value: number, scale: number): number {
  const factor = 10 ** scale;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
function fail(code: string): never { throw new Error(code); }

export function buildAtomicPaperPayload(input: AtomicPaperPayloadInput): AtomicPaperPayload {
  if (!input || !UUID.test(input.task_id) || !UUID.test(input.source_task_id)) fail('PAPER_RPC_TASK_UUID_INVALID');
  const { signal, fill, state } = input;
  if (!signal || signal.task_id !== input.task_id || signal.source_task_id !== input.source_task_id
    || signal.provenance_ref !== input.source_task_id || !signal.valid || !UUID.test(signal.provenance_ref)) {
    fail('PAPER_RPC_SOURCE_PROVENANCE_INVALID');
  }
  if (!fill || fill.intent_id !== input.task_id || fill.symbol !== signal.symbol
    || fill.provenance_ref !== input.source_task_id || fill.reference_price !== signal.reference_price) {
    fail('PAPER_RPC_FILL_PROVENANCE_MISMATCH');
  }
  if (!state || state.paperOnly !== true || state.liveTrading !== false
    || !Array.isArray(state.openPositions) || !Number.isFinite(state.equityUsd) || state.equityUsd <= 0) {
    fail('PAPER_RPC_STATE_INVALID');
  }
  if (!Number.isFinite(input.fee_bps) || input.fee_bps < 0 || input.fee_bps > 10
    || !Number.isFinite(input.slippage_bps) || input.slippage_bps < 0 || input.slippage_bps > 10) {
    fail('PAPER_RPC_COST_BOUNDS_INVALID');
  }
  if (fill.side !== 'ENTRY' && fill.side !== 'EXIT') fail('PAPER_RPC_FILL_SIDE_INVALID');
  if (fill.position_side !== 'LONG' && fill.position_side !== 'SHORT') fail('PAPER_RPC_POSITION_SIDE_MISSING');
  if (!fill.position_id || !Number.isFinite(fill.margin_usd) || !(fill.margin_usd! > 0)
    || !Number.isFinite(fill.leverage) || !(fill.leverage! > 0) || fill.leverage! > 10
    || !Number.isFinite(fill.notional_usd) || !(fill.notional_usd! > 0)
    || Math.abs(fill.notional_usd! - fill.margin_usd! * fill.leverage!) > 0.00000001) {
    fail('PAPER_RPC_POSITION_SIZING_INVALID');
  }
  const side = fill.side === 'EXIT' ? 'EXIT' : fill.position_side === 'LONG' ? 'ENTRY_LONG' : 'ENTRY_SHORT';
  if ((fill.side === 'ENTRY' && signal.direction !== fill.position_side)
    || (fill.side === 'EXIT' && signal.direction !== 'NEUTRAL')) fail('PAPER_RPC_SIGNAL_SIDE_MISMATCH');

  const startingCash = input.starting_cash_usd ?? 10_000;
  if (!Number.isFinite(startingCash) || startingCash <= 0 || (side !== 'EXIT' && fill.notional_usd! > startingCash * 0.10)) {
    fail('PAPER_RPC_NOTIONAL_CAP_EXCEEDED');
  }
  const expectedExecution = round(fill.reference_price * (
    side === 'ENTRY_LONG' ? 1 + input.slippage_bps / 10_000
      : side === 'ENTRY_SHORT' ? 1 - input.slippage_bps / 10_000
        : fill.position_side === 'LONG' ? 1 - input.slippage_bps / 10_000
          : 1 + input.slippage_bps / 10_000
  ), 10);
  const expectedFee = round(expectedExecution * fill.quantity * input.fee_bps / 10_000, 8);
  const expectedSlippage = round(fill.reference_price * fill.quantity * input.slippage_bps / 10_000, 8);
  if (fill.execution_price !== expectedExecution || fill.fee_usd !== expectedFee
    || fill.slippage_usd !== expectedSlippage) fail('PAPER_RPC_COST_MODEL_MISMATCH');

  const position = state.openPositions.find((row) => row.id === fill.position_id);
  if (side === 'EXIT' ? Boolean(position) : !position) fail('PAPER_RPC_POSITION_STATE_MISMATCH');
  if (position && (position.symbol !== fill.symbol || position.side !== fill.position_side
    || position.quantity !== fill.quantity || position.marginUsd !== fill.margin_usd
    || position.leverage !== fill.leverage || position.notionalUsd !== fill.notional_usd)) {
    fail('PAPER_RPC_POSITION_STATE_MISMATCH');
  }

  const intent = {
    idempotency_key: `${input.task_id}:paper-cycle`,
    intent_id: input.task_id,
    symbol: fill.symbol,
    side,
    quantity: fill.quantity,
    reference_price: fill.reference_price,
    provenance_ref: input.source_task_id,
    status: 'recorded',
  };
  const rpcFill = {
    fill_id: `${input.task_id}:paper-fill`,
    intent_id: input.task_id,
    symbol: fill.symbol,
    side,
    quantity: fill.quantity,
    reference_price: fill.reference_price,
    execution_price: expectedExecution,
    fee_usd: expectedFee,
    slippage_usd: expectedSlippage,
    realised_pnl_usd: fill.realized_pnl_usd,
    provenance_ref: input.source_task_id,
    position_id: fill.position_id,
    position_side: fill.position_side,
    margin_usd: fill.margin_usd,
    leverage: fill.leverage,
    notional_usd: fill.notional_usd,
  };
  return { p_task_id: input.task_id, p_intent: intent, p_fill: rpcFill, p_state: state };
}
