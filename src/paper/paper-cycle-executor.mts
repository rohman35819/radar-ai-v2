/**
 * PaperExecutionEngine adapter. Emits durable fills from actual ENTRY/EXIT events,
 * position quantity and closed-trade records; no synthetic score-as-quantity path.
 */
import { PaperExecutionEngine, type PaperState, type ExecutionEvent } from '../quant/quantFeeder.ts';
import type { PaperCycleExecutor, PaperCycleExecution } from './task-runner.mts';
import type { PaperDurableStore, PaperFill } from './durable-store.mts';

export interface PaperExecutorConfig {
  readonly store: PaperDurableStore;
  readonly engineConfig?: ConstructorParameters<typeof PaperExecutionEngine>[0];
}

function market(symbol: string, price: number, timestamp: number): Record<string, unknown> {
  return {
    symbol,
    ticker: { symbol, bidPrice: price * 0.9995, bidQty: 100, askPrice: price * 1.0005, askQty: 100 },
    orderBook: {
      bids: Array.from({ length: 10 }, (_, index) => ({ price: price * (0.9995 - index * 0.0001), qty: 100 })),
      asks: Array.from({ length: 10 }, (_, index) => ({ price: price * (1.0005 + index * 0.0001), qty: 100 })),
    },
    orderBookHistory: [], trades: [], derivatives: {},
    candlesByTimeframe: { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] },
    lastPrice: price, updatedAt: timestamp,
  };
}

function snapshot(symbol: string, direction: 'LONG' | 'SHORT' | 'NEUTRAL', score: number, timestamp: number, kellyFraction: number): Record<string, unknown> {
  return {
    symbol, timeframe: 'M5', compositeAlphaScore: score,
    categoryScores: { return_momentum_volatility: 0, mean_reversion_statarb: 0, simulation_greeks_risk: 0 },
    roleScores: { SIGNAL: 0, RISK_FILTER: 1, RET: 0, SIZING: 0 },
    riskFilterStrength: 1, sizingScore: 0, formulas: [],
    diagnostics: { atr: 0.2, kellyFraction },
    direction, evaluatedAt: timestamp, paperOnly: true, liveTrading: false,
  };
}

function round(value: number, scale: number): number {
  const factor = 10 ** scale;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function adversePrice(reference: number, side: 'LONG' | 'SHORT', action: 'ENTRY' | 'EXIT', bps: number): number {
  const rate = bps / 10_000;
  const buy = (action === 'ENTRY' && side === 'LONG') || (action === 'EXIT' && side === 'SHORT');
  return round(reference * (buy ? 1 + rate : 1 - rate), 10);
}

function toFills(
  events: readonly ExecutionEvent[],
  before: PaperState,
  after: PaperState,
  request: Parameters<PaperCycleExecutor>[0],
): PaperFill[] {
  const fills: PaperFill[] = [];
  const feeRate = request.fee_bps / 10_000;
  for (const event of events) {
    if (event.type !== 'ENTRY' && event.type !== 'EXIT_TP' && event.type !== 'EXIT_SL') continue;
    const side = event.type === 'ENTRY' ? 'ENTRY' as const : 'EXIT' as const;
    const position = side === 'ENTRY'
      ? after.openPositions.find((item) => item.id === event.tradeId)
      : before.openPositions.find((item) => item.id === event.tradeId);
    if (!position || !(position.quantity > 0) || !(event.price > 0)) throw new Error('PAPER_ENGINE_EVENT_POSITION_MISSING');
    const fee = round(event.price * position.quantity * feeRate, 8);
    const slippage = round(request.signal.reference_price * position.quantity * (request.slippage_bps / 10_000), 8);
    const closed = side === 'EXIT' ? after.log.find((item) => item.id === event.tradeId && item.closedAt === event.timestamp) : undefined;
    fills.push({
      fill_id: `${request.signal.task_id}:paper-fill:${side.toLowerCase()}`,
      intent_id: request.signal.task_id,
      symbol: position.symbol,
      side,
      quantity: position.quantity,
      reference_price: request.signal.reference_price,
      execution_price: event.price,
      fee_usd: fee,
      slippage_usd: slippage,
      realized_pnl_usd: closed?.pnlUsd ?? 0,
      position_id: position.id,
      position_side: position.side,
      margin_usd: position.marginUsd,
      leverage: position.leverage,
      notional_usd: position.notionalUsd,
      timestamp: new Date(request.nowMs).toISOString(),
      provenance_ref: request.signal.provenance_ref,
    });
  }
  return fills;
}

export function createEngineBackedPaperExecutor(config: PaperExecutorConfig): PaperCycleExecutor {
  if (!config || !config.store || typeof config.store.load !== 'function') throw new Error('PAPER_EXECUTOR_INVALID_CONFIG');
  let engine: PaperExecutionEngine | null = null;
  return async (request): Promise<PaperCycleExecution> => {
    if (!request || !request.signal) throw new Error('PAPER_EXECUTOR_INVALID_REQUEST');
    const signal = request.signal;
    if (!Number.isFinite(signal.reference_price) || signal.reference_price <= 0) throw new Error('PAPER_EXECUTOR_INVALID_PRICE');
    if (!engine) {
      engine = new PaperExecutionEngine(config.engineConfig);
      const durable = await config.store.load();
      if (durable && durable.state) engine.hydrate(durable.state);
    }
    const currentConfig = engine.getConfig();
    engine.setConfig({
      feeBpsPerSide: request.fee_bps,
      maxMarginFractionPerTrade: Math.min(currentConfig.maxMarginFractionPerTrade, request.max_exposure),
    });
    const before = engine.getState();
    const existing = before.openPositions.find((position) => position.symbol === signal.symbol);
    const intendedFraction = Math.min(currentConfig.maxMarginFractionPerTrade,
      Math.max(currentConfig.minFractionWhenConfirmed, request.requested_margin_fraction));
    const expectedMargin = Math.max(currentConfig.minMarginUsd, before.equityUsd * intendedFraction);
    const expectedNotional = expectedMargin * currentConfig.leverage;
    if (signal.direction !== 'NEUTRAL' && expectedMargin > before.equityUsd * request.max_exposure) {
      throw new Error('PAPER_MARGIN_CAP_EXCEEDED');
    }
    // The SQL ledger currently caps entry notional at 10% of starting cash.
    if (signal.direction !== 'NEUTRAL' && expectedNotional > currentConfig.startingEquityUsd * 0.10) {
      throw new Error('PAPER_NOTIONAL_CAP_EXCEEDED');
    }
    // Never pyramid or reverse a symbol in one cycle. Existing positions are managed
    // only by the engine's TP/SL exit logic; a fresh entry needs a later task.
    const engineDirection = existing ? 'NEUTRAL' as const : signal.direction;
    const positionSide = signal.direction === 'NEUTRAL' ? existing?.side : signal.direction;
    const action = signal.direction === 'NEUTRAL' ? 'EXIT' as const : 'ENTRY' as const;
    const executionPrice = positionSide
      ? adversePrice(signal.reference_price, positionSide, action, request.slippage_bps)
      : signal.reference_price;
    const score = signal.direction === 'NEUTRAL' ? 0 : Math.abs(signal.compositeAlphaScore);
    const events = engine.evaluate(
       snapshot(signal.symbol, engineDirection, engineDirection === 'NEUTRAL' ? 0 : score, request.nowMs,
        request.requested_margin_fraction) as never,
      market(signal.symbol, executionPrice, request.nowMs) as never,
    );
    if (!Array.isArray(events)) throw new Error('PAPER_ENGINE_EVENTS_INVALID');
    const state = engine.getState();
    if (state.paperOnly !== true || state.liveTrading !== false) throw new Error('PAPER_ENGINE_LIVE_STATE_REJECTED');
    const fills = toFills(events, before, state, request);
    if (fills.length > 1) throw new Error('PAPER_ENGINE_MULTIPLE_EVENTS_UNSUPPORTED');
    return { state, fills };
  };
}
