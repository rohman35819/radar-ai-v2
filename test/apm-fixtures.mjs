/** Deterministic fixtures for the APM end-to-end simulation suite. */
import { buildExitPolicyV1 } from '../src/protection/index.mts';
import { createApm, MemoryLeaseStore, ApmTaskRunner, MemoryWorkerRpc } from '../src/apm/index.mts';

export { createApm, MemoryLeaseStore, ApmTaskRunner, MemoryWorkerRpc };

export const NOW_MS = Date.parse('2026-12-04T00:00:00.000Z');
export const FILTERS = Object.freeze({
  tick_size: 0.1, step_size: 0.1, min_quantity: 0.1, max_quantity: 1000, min_notional: 10,
});

export function iso(offset = 0) { return new Date(NOW_MS + offset).toISOString(); }

export function snapshot(options = {}) {
  const side = options.side ?? 'LONG';
  return {
    symbol: options.symbol ?? 'BTCUSDT', side,
    position_mode: options.position_mode ?? 'one-way',
    margin_mode: options.margin_mode ?? 'isolated',
    quantity: options.quantity ?? 2,
    entry_price: options.entry ?? 100,
    mark_price: options.mark ?? 100,
    last_price: options.mark ?? 100,
    liquidation_price: side === 'LONG' ? 50 : 150,
    observed_at: options.observed_at ?? iso(),
    source: 'apm-fixture',
  };
}

export function plan(options = {}) {
  return {
    plan_id: options.plan_id ?? 'APM-1',
    symbol: options.symbol ?? 'BTCUSDT',
    side: options.side ?? 'LONG',
    position_mode: options.position_mode ?? 'one-way',
    margin_mode: options.margin_mode ?? 'isolated',
    entry_reference_price: options.entry ?? 100,
    initial_risk: options.initial_risk ?? 10,
    planned_quantity: options.quantity ?? 2,
    initial_stop_price: options.stop ?? (options.side === 'SHORT' ? 110 : 90),
    tp_ladder: options.tp_ladder ?? [
      { r_multiple: 3, fraction_of_original: 0.25 },
      { r_multiple: 4, fraction_of_original: 0.25 },
      { r_multiple: 5, fraction_of_original: 0.25 },
    ],
    runner_fraction: options.runner_fraction ?? 0.25,
    provider: options.provider ?? 'groq-free',
    provenance_ref: options.provenance_ref ?? 'fixture://issue-260',
  };
}

export function proposal(options = {}) {
  return {
    proposal_id: options.proposal_id ?? 'AI-1',
    policy_id: options.policy_id ?? 'APM-1',
    policy_version: 1,
    actor: 'nexus',
    observed_at: options.observed_at ?? iso(),
    target_state: options.target_state ?? 'RUNNER_ARMING',
    stop_price: options.stop_price ?? 105,
    target_r: null,
    remaining_quantity: null,
    provider: options.provider ?? 'groq-free',
    rationale: 'fixture proposal',
    trend_valid: options.trend_valid ?? true,
    structure_valid: options.structure_valid ?? true,
    liquidity_ok: options.liquidity_ok ?? true,
  };
}

export async function setup(options = {}) {
  const lib = await import('../src/apm/index.mts');
  const protection = await import('../src/protection/index.mts');
  const snap = snapshot(options.snapshot ?? {});
  const pol = plan({ side: snap.side, position_mode: snap.position_mode,
    margin_mode: snap.margin_mode, ...(options.plan ?? {}) });
  const adapter = new protection.SimulatedFuturesAdapter({ position: snap, filters: FILTERS,
    faults: options.faults ?? {}, now: () => NOW_MS });
  const store = options.store ?? new MemoryLeaseStore(() => NOW_MS);
  const manager = createApm({ adapter, plans: options.plans ?? [pol], symbols: options.symbols ?? [snap.symbol],
    store, now: () => NOW_MS, worker_id: options.worker_id ?? 'apm-test' });
  return { ...lib, ...protection, adapter, store, manager, plan: pol, snapshot: snap };
}

export { buildExitPolicyV1 };
