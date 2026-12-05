/**
 * Real paper-cycle executor backed by the existing PaperExecutionEngine.
 *
 * No exchange client, credentials or live order path. On first use the engine
 * is hydrated from the durable store, so a Termux/server restart resumes the
 * same positions, SL/TP levels, realised PnL and cooldowns. The runner owns
 * the final state save; this factory only reads durable state.
 */
import { PaperExecutionEngine, type PaperState } from '../quant/quantFeeder.ts';
import type { PaperCycleExecutor } from './task-runner.mts';
import type { PaperDurableStore } from './durable-store.mts';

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

function snapshot(symbol: string, direction: 'LONG' | 'SHORT' | 'NEUTRAL', score: number, timestamp: number): Record<string, unknown> {
  return {
    symbol, timeframe: 'M5', compositeAlphaScore: score,
    categoryScores: { return_momentum_volatility: 0, mean_reversion_statarb: 0, simulation_greeks_risk: 0 },
    roleScores: { SIGNAL: 0, RISK_FILTER: 1, RET: 0, SIZING: 0 },
    riskFilterStrength: 1, sizingScore: 0, formulas: [],
    diagnostics: { atr: 0.2, kellyFraction: 0.05 },
    direction, evaluatedAt: timestamp, paperOnly: true, liveTrading: false,
  };
}

export function createEngineBackedPaperExecutor(config: PaperExecutorConfig): PaperCycleExecutor {
  if (!config || !config.store || typeof config.store.load !== 'function') throw new Error('PAPER_EXECUTOR_INVALID_CONFIG');
  let engine: PaperExecutionEngine | null = null;
  return async (request) => {
    if (!request || !request.signal) return null;
    const signal = request.signal;
    if (!Number.isFinite(signal.reference_price) || signal.reference_price <= 0) return null;
    if (!engine) {
      engine = new PaperExecutionEngine(config.engineConfig);
      const durable = await config.store.load();
      if (durable && durable.state) engine.hydrate(durable.state);
    }
    const direction = signal.direction === 'NEUTRAL' ? 'NEUTRAL' : signal.direction;
    const score = direction === 'NEUTRAL' ? 0 : Math.min(1, Math.abs(scoreOf(signal.compositeAlphaScore)));
    const events = engine.evaluate(
      snapshot(signal.symbol, direction, score, request.nowMs) as never,
      market(signal.symbol, signal.reference_price, request.nowMs) as never,
    );
    if (!Array.isArray(events)) return null;
    const state: PaperState = engine.getState();
    return state.paperOnly === true && state.liveTrading === false ? state : null;
  };
}

function scoreOf(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
