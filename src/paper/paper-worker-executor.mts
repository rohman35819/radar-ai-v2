/**
 * Stateless, restart-safe paper engine invocation for the canonical Edge Worker.
 * Requires real, fresh market data in the task payload; never fabricates liquidity.
 */
import {
  PaperExecutionEngine,
  type PaperConfig,
  type PaperState,
  type SymbolMarketData,
  type ExecutionEvent,
} from '../quant/quantFeeder.ts';
import type { TimeframeId } from '../quant/quantEngine.ts';
import type { PaperFill } from './durable-store.mts';

export interface PaperWorkerSignal {
  readonly task_id: string;
  readonly source_task_id: string;
  readonly provenance_ref: string;
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  readonly compositeAlphaScore: number;
  readonly reference_price: number;
  readonly as_of: string;
  readonly valid: boolean;
  readonly risk_filter_strength: number;
  readonly atr: number;
  readonly kelly_fraction: number;
}

export interface PaperWorkerExecutionInput {
  readonly signal: PaperWorkerSignal;
  readonly market: SymbolMarketData;
  readonly previous_state: PaperState | null;
  readonly now_ms: number;
  readonly fee_bps: number;
  readonly slippage_bps: number;
  readonly max_notional_fraction?: number;
}

export interface PaperWorkerExecutionResult {
  readonly status: 'filled' | 'no_action';
  readonly state: PaperState;
  readonly fill: PaperFill | null;
  readonly events: readonly ExecutionEvent[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const finitePositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

function validateInput(input: PaperWorkerExecutionInput): void {
  const s = input?.signal;
  const m = input?.market;
  if (!s || !UUID.test(s.task_id) || !UUID.test(s.source_task_id)
    || s.provenance_ref !== s.source_task_id || !s.valid
    || !/^[A-Z0-9]{5,20}$/.test(s.symbol) || !['LONG','SHORT','NEUTRAL'].includes(s.direction)
    || !finitePositive(s.reference_price) || !Number.isFinite(Date.parse(s.as_of))
    || !/(?:Z|[+-]\d{2}:\d{2})$/.test(s.as_of)
    || input.now_ms - Date.parse(s.as_of) < 0 || input.now_ms - Date.parse(s.as_of) > 90_000
    || !Number.isFinite(s.compositeAlphaScore) || Math.abs(s.compositeAlphaScore) > 1
    || !Number.isFinite(s.risk_filter_strength) || s.risk_filter_strength < 0 || s.risk_filter_strength > 1
    || !Number.isFinite(s.atr) || s.atr < 0
    || !Number.isFinite(s.kelly_fraction) || s.kelly_fraction < 0 || s.kelly_fraction > 1) {
    throw new Error('PAPER_WORKER_SIGNAL_INVALID');
  }
  if (!m || m.symbol !== s.symbol || !finitePositive(m.lastPrice)
    || !Number.isFinite(m.updatedAt) || m.updatedAt > input.now_ms
    || input.now_ms - m.updatedAt > 90_000
    || Math.abs(m.lastPrice - s.reference_price) / s.reference_price > 0.005
    || !m.ticker || !finitePositive(m.ticker.bidPrice) || !finitePositive(m.ticker.askPrice)
    || m.ticker.bidPrice > m.ticker.askPrice
    || !m.orderBook || !Array.isArray(m.orderBook.bids) || !Array.isArray(m.orderBook.asks)
    || m.orderBook.bids.length < 5 || m.orderBook.asks.length < 5) {
    throw new Error('PAPER_WORKER_MARKET_SNAPSHOT_INVALID');
  }
  if (!Number.isFinite(input.now_ms) || input.now_ms <= 0
    || !Number.isFinite(input.fee_bps) || input.fee_bps < 0 || input.fee_bps > 10
    || !Number.isFinite(input.slippage_bps) || input.slippage_bps < 0 || input.slippage_bps > 10
    || (input.max_notional_fraction !== undefined
      && (!Number.isFinite(input.max_notional_fraction) || input.max_notional_fraction <= 0 || input.max_notional_fraction > 0.1))) {
    throw new Error('PAPER_WORKER_EXECUTION_CONFIG_INVALID');
  }
}

function toFill(
  event: ExecutionEvent, before: PaperState, after: PaperState,
  signal: PaperWorkerSignal, nowMs: number,
): PaperFill {
  if (event.type === 'ENTRY') {
    const p = after.openPositions.find((row) => row.id === event.tradeId);
    if (!p) throw new Error('PAPER_WORKER_ENTRY_POSITION_MISSING');
    return {
      fill_id: `${signal.task_id}:paper-fill`, intent_id: signal.task_id, symbol: p.symbol,
      side: p.side === 'LONG' ? 'ENTRY_LONG' : 'ENTRY_SHORT',
      quantity: p.quantity, reference_price: p.referenceEntryPrice, execution_price: p.entryPrice,
      fee_usd: p.entryFeeUsd, slippage_usd: p.entrySlippageUsd, realized_pnl_usd: 0,
      margin_usd: p.marginUsd, leverage: p.leverage, notional_usd: p.notionalUsd, position_id: p.id,
      timestamp: new Date(nowMs).toISOString(), provenance_ref: signal.source_task_id,
    };
  }
  if (event.type === 'EXIT_TP' || event.type === 'EXIT_SL') {
    const trade = after.log.find((row) => row.id === event.tradeId);
    const prior = before.openPositions.find((row) => row.id === event.tradeId);
    if (!trade || !prior) throw new Error('PAPER_WORKER_EXIT_POSITION_MISSING');
    return {
      fill_id: `${signal.task_id}:paper-fill`, intent_id: signal.task_id, symbol: trade.symbol,
      side: 'EXIT', quantity: trade.quantity, reference_price: trade.referenceExitPrice,
      execution_price: trade.exitPrice, fee_usd: trade.exitFeeUsd, slippage_usd: trade.exitSlippageUsd,
      realized_pnl_usd: trade.grossPnlUsd, margin_usd: trade.marginUsd, leverage: trade.leverage,
      notional_usd: trade.notionalUsd, position_id: trade.id,
      timestamp: new Date(nowMs).toISOString(), provenance_ref: signal.source_task_id,
    };
  }
  throw new Error('PAPER_WORKER_EVENT_NOT_FILL');
}

export function executePaperWorkerCycle(input: PaperWorkerExecutionInput): PaperWorkerExecutionResult {
  validateInput(input);
  const { signal, market, previous_state: previous, now_ms: nowMs } = input;
  const config: Partial<PaperConfig> = {
    feeBpsPerSide: input.fee_bps,
    slippageBpsPerSide: input.slippage_bps,
    maxNotionalFraction: input.max_notional_fraction ?? 0.1,
  };
  const engine = new PaperExecutionEngine(config);
  if (previous) engine.hydrate(previous);
  const before = engine.getState();
  const snapshot = {
    symbol: signal.symbol, timeframe: signal.timeframe,
    compositeAlphaScore: signal.compositeAlphaScore,
    categoryScores: { return_momentum_volatility: 0, mean_reversion_statarb: 0, simulation_greeks_risk: 0 },
    roleScores: { SIGNAL: 0, RISK_FILTER: 1, RET: 0, SIZING: 0 },
    riskFilterStrength: signal.risk_filter_strength, sizingScore: 0, formulas: [],
    diagnostics: { atr: signal.atr, kellyFraction: signal.kelly_fraction },
    direction: signal.direction, evaluatedAt: nowMs, paperOnly: true, liveTrading: false,
  };
  const events = engine.evaluate(snapshot as never, market);
  const state = engine.getState();
  if (state.paperOnly !== true || state.liveTrading !== false) throw new Error('PAPER_WORKER_STATE_INVALID');
  const event = events.find((item) => item.type === 'ENTRY' || item.type === 'EXIT_TP' || item.type === 'EXIT_SL');
  if (!event) return { status: 'no_action', state, fill: null, events };
  return { status: 'filled', state, fill: toFill(event, before, state, signal, nowMs), events };
}
