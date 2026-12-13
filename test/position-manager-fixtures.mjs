/** Deterministic in-memory double of the private `radar_pm` SQL contract. */
import { progressPct, unrealizedPnl } from '../src/position-manager/exit-plan.mts';

export const PM_NOW = Date.parse('2026-12-13T00:00:00.000Z');

const clone = (value) => value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
const round8 = (value) => Math.round(value * 1e8) / 1e8;

export function proposal(options = {}) {
  return {
    proposal_id: options.proposal_id ?? 'PM-1',
    decision: options.decision ?? 'ACCEPTED',
    reasons: options.reasons ?? [],
    symbol: options.symbol ?? 'BTCUSDT',
    side: options.side ?? 'LONG',
    reference_price: options.reference_price ?? 100,
    quantity: options.quantity ?? 1,
    notional_usd: options.notional_usd ?? 100,
    stop_loss_price: options.stop_loss_price ?? 97,
    tp1_price: options.tp1_price ?? 103,
    tp2_price: options.tp2_price ?? 106,
    tp3_price: options.tp3_price ?? 109,
    initial_risk: options.initial_risk ?? 3,
    trailing_stop_enabled: options.trailing_stop_enabled ?? false,
    strategy_id: options.strategy_id ?? 'ict-scalp',
    provenance_ref: options.provenance_ref ?? 'fixture://pm-1',
    created_at: options.created_at ?? new Date(PM_NOW).toISOString(),
  };
}

export function exitEvent(plan, stage, price, quantity, options = {}) {
  const sign = plan.side === 'LONG' ? 1 : -1;
  const exec = round8(price * (sign > 0 ? 0.99999 : 1.00001));
  const gross = round8((exec - plan.entry_price) * quantity * sign);
  const fee = round8(exec * quantity * (options.feeBps ?? 4) / 10000);
  const share = round8(plan.entry_fee_usd * (quantity / plan.entry_quantity));
  return {
    event_id: `${plan.plan_id}:${stage}`,
    plan_id: plan.plan_id,
    idempotency_key: `${plan.plan_id}:${stage}`,
    stage,
    symbol: plan.symbol,
    side: plan.side,
    mark_price: price,
    execution_price: exec,
    quantity,
    fee_usd: fee,
    slippage_usd: round8(Math.abs(exec - price) * quantity),
    gross_pnl_usd: gross,
    net_pnl_usd: round8(gross - fee - share),
    closed_at: new Date(options.at ?? PM_NOW).toISOString(),
    provenance_ref: plan.provenance_ref,
    strategy_id: plan.strategy_id,
    reason: options.reason ?? `${stage}_HIT`,
  };
}

/** Returns a fresh adapter over the SAME durable state: simulates a process restart. */
export function createMemoryLedger(options = {}) {
  const now = options.now ?? (() => PM_NOW);
  const state = options.state ?? {
    account: {
      account_id: 'radar-paper-virtual-pm', starting_cash_usd: 10000, cash_usd: 10000,
      realized_pnl_usd: 0, fees_usd: 0, slippage_usd: 0, paper_only: true,
      live_trading: false, execute_trade: false, withdraw: false, autonomy_stage: 1,
      daily_budget_usd: 0,
    },
    positions: new Map(),
    proposals: new Map(),
    events: [],
    rejections: [],
    leases: new Map(),
  };
  const fenceValid = (fence) => {
    if (!fence || fence.key !== 'radar-pm-cycle') return false;
    const lease = state.leases.get(fence.key);
    return !!lease && lease.owner === fence.worker && lease.token === fence.token && lease.expires_at_ms > now();
  };
  const reject = (kind, ref, reason, detail = {}) => state.rejections.push({ kind, ref, reason, detail });
  const applyBalance = (event) => {
    state.account.cash_usd = round8(state.account.cash_usd + event.execution_price * event.quantity - event.fee_usd);
    state.account.realized_pnl_usd = round8(state.account.realized_pnl_usd + event.net_pnl_usd);
    state.account.fees_usd = round8(state.account.fees_usd + event.fee_usd);
    state.account.slippage_usd = round8(state.account.slippage_usd + event.slippage_usd);
  };
  const db = {
    readSafety: async () => clone(state.account),
    listOpenPositions: async () => [...state.positions.values()].filter((p) => p.status === 'OPEN').map(clone),
    getPosition: async (id) => clone(state.positions.get(id) ?? null),
    recordProposal: async (record) => {
      if (state.proposals.has(record.proposal_id)) return { status: 'duplicate', reason: '' };
      if (record.decision !== 'ACCEPTED' && record.decision !== 'REJECTED') {
        reject('proposal', record.proposal_id, 'PM_PROPOSAL_INVALID', record);
        return { status: 'rejected', reason: 'PM_PROPOSAL_INVALID' };
      }
      state.proposals.set(record.proposal_id, clone(record));
      return { status: 'recorded', reason: '' };
    },
    openPosition: async (position, fence) => {
      if (!fenceValid(fence)) { reject('position', position.plan_id, 'PM_FENCE_INVALID'); return { status: 'rejected', reason: 'PM_FENCE_INVALID' }; }
      const account = state.account;
      if (!account.paper_only || account.live_trading || account.execute_trade || account.withdraw) {
        return { status: 'rejected', reason: 'PM_SAFETY_VIOLATION' };
      }
      if (state.positions.has(position.plan_id)) return { status: 'duplicate', reason: '' };
      const stored = clone(position);
      state.positions.set(stored.plan_id, stored);
      const notional = round8(stored.entry_price * stored.entry_quantity);
      account.cash_usd = round8(account.cash_usd - notional - stored.entry_fee_usd);
      account.fees_usd = round8(account.fees_usd + stored.entry_fee_usd);
      return { status: 'opened', reason: '' };
    },
    applyExits: async (planId, events, fence) => {
      if (!fenceValid(fence)) {
        reject('exit', planId, 'PM_FENCE_INVALID');
        return { status: 'rejected', accepted: [], duplicates: [], rejected: [{ idempotency_key: '', reason: 'PM_FENCE_INVALID' }], position: null };
      }
      const position = state.positions.get(planId);
      if (!position || position.status !== 'OPEN') {
        return { status: 'rejected', accepted: [], duplicates: [], rejected: [{ idempotency_key: '', reason: 'PM_POSITION_NOT_OPEN' }], position: clone(position ?? null) };
      }
      const accepted = [], duplicates = [];
      let remaining = position.remaining_quantity;
      const stages = [...position.closed_stages];
      for (const event of events) {
        if (state.events.some((e) => e.idempotency_key === event.idempotency_key)) {
          duplicates.push(event.idempotency_key);
          continue;
        }
        if (event.plan_id !== planId || event.symbol !== position.symbol || event.side !== position.side
          || !['TP1', 'TP2', 'TP3', 'SL'].includes(event.stage) || event.quantity <= 0
          || event.execution_price <= 0 || event.quantity > remaining + 1e-9 || stages.includes(event.stage)) {
          reject('exit', event.idempotency_key, 'PM_EXIT_INVALID', event);
          return { status: 'rejected', accepted: [], duplicates: [], rejected: [{ idempotency_key: event.idempotency_key, reason: 'PM_EXIT_INVALID' }], position: clone(position) };
        }
        const share = round8(position.entry_fee_usd * (event.quantity / position.entry_quantity));
        const sign = position.side === 'LONG' ? 1 : -1;
        const gross = round8((event.execution_price - position.entry_price) * event.quantity * sign);
        if (Math.abs(event.gross_pnl_usd - gross) > 0.01
          || Math.abs(event.net_pnl_usd - round8(gross - event.fee_usd - share)) > 0.01) {
          reject('exit', event.idempotency_key, 'PM_EXIT_PNL_MISMATCH', event);
          return { status: 'rejected', accepted: [], duplicates: [], rejected: [{ idempotency_key: event.idempotency_key, reason: 'PM_EXIT_PNL_MISMATCH' }], position: clone(position) };
        }
        const stored = clone(event);
        state.events.push(stored);
        applyBalance(stored);
        accepted.push(event.idempotency_key);
        remaining = round8(remaining - event.quantity);
        stages.push(event.stage);
        if (remaining <= 1e-9) {
          remaining = 0;
          position.status = event.stage === 'SL' ? 'CLOSED_SL' : 'CLOSED_TP';
        }
      }
      position.remaining_quantity = remaining;
      position.closed_stages = stages;
      return {
        status: accepted.length === 0 ? 'duplicate' : 'applied',
        accepted, duplicates, rejected: [], position: clone(position),
      };
    },
    setTrailingStop: async (planId, price, fence) => {
      if (!fenceValid(fence)) return { status: 'rejected', reason: 'PM_FENCE_INVALID' };
      const position = state.positions.get(planId);
      if (!position || position.status !== 'OPEN') return { status: 'rejected', reason: 'PM_POSITION_NOT_OPEN' };
      if (!position.trailing_stop_enabled) return { status: 'rejected', reason: 'PM_TRAILING_DISABLED' };
      const improved = position.side === 'LONG' ? price > position.trailing_stop_price : price < position.trailing_stop_price;
      if (!improved) return { status: 'unchanged', reason: 'PM_TRAILING_NOT_IMPROVED' };
      position.trailing_stop_price = price;
      return { status: 'updated', reason: 'PM_TRAILING_RATCHET' };
    },
    claim: async (key, worker, seconds, nowMs) => {
      if (key !== 'radar-pm-cycle') return null;
      const lease = state.leases.get(key);
      if (!lease) {
        const next = { key, owner: worker, token: 1, expires_at_ms: nowMs + seconds * 1000 };
        state.leases.set(key, next);
        return clone({ key, worker, token: next.token, expires_at_ms: next.expires_at_ms });
      }
      if (lease.owner === worker && lease.expires_at_ms > now()) {
        lease.expires_at_ms = now() + seconds * 1000;
        return clone({ key, worker, token: lease.token, expires_at_ms: lease.expires_at_ms });
      }
      if (lease.expires_at_ms > now()) return null;
      lease.owner = worker;
      lease.token += 1;
      lease.expires_at_ms = now() + seconds * 1000;
      return clone({ key, worker, token: lease.token, expires_at_ms: lease.expires_at_ms });
    },
    renew: async (fence, nowMs) => {
      if (!fenceValid(fence)) return false;
      state.leases.get(fence.key).expires_at_ms = nowMs + 60000;
      return true;
    },
    release: async (fence) => {
      if (!fenceValid(fence)) return false;
      state.leases.delete(fence.key);
      return true;
    },
    listEvents: async (limit) => state.events.slice(-Math.max(1, Math.min(limit, 500))).map(clone),
    dashboard: async (marks) => {
      const account = clone(state.account);
      const positions = [...state.positions.values()].filter((p) => p.status === 'OPEN').map((p) => {
        const mark = marks[p.symbol] ?? p.entry_price;
        const decimals = 2;
        const sign = p.side === 'LONG' ? 1 : -1;
        const share = p.entry_fee_usd * (p.remaining_quantity / p.entry_quantity);
        return {
          plan_id: p.plan_id, symbol: p.symbol, side: p.side, status: p.status,
          entry_price: p.entry_price, mark_price: mark, remaining_quantity: p.remaining_quantity,
          stop_loss_price: p.stop_loss_price, tp1_price: p.tp1_price, tp2_price: p.tp2_price,
          tp3_price: p.tp3_price, progress_pct: progressPct(p, mark, decimals),
          realized_pnl_usd: round8(state.events.filter((e) => e.plan_id === p.plan_id)
            .reduce((sum, e) => sum + e.net_pnl_usd, 0)),
          unrealized_pnl_usd: unrealizedPnl(p, mark, { fee_bps: 4, slippage_bps: 1, max_data_age_ms: 90000 }),
          trailing_stop_enabled: p.trailing_stop_enabled, reason: p.status,
        };
      });
      const equity = round8(account.cash_usd + positions.reduce((sum, p) => sum + p.unrealized_pnl_usd, 0));
      return { account, equity_usd: equity, positions, events: state.events.map(clone), reasons: [] };
    },
  };
  return { db, state };
}
