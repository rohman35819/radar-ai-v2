/** Shared deterministic fixtures for the protection-engine fault-injection suite. */
import { buildExitPolicyV1 } from '../src/protection/index.mts';

export const NOW_MS = Date.parse('2026-12-04T00:00:00.000Z');

export const FILTERS = Object.freeze({
  tick_size: 0.1, step_size: 0.1, min_quantity: 0.1, max_quantity: 1000, min_notional: 10,
});

export function iso(offsetMs = 0) { return new Date(NOW_MS + offsetMs).toISOString(); }

export function snapshot(options = {}) {
  const side = options.side ?? 'LONG';
  const quantity = options.quantity ?? 2;
  const entry = options.entry ?? 100;
  return {
    symbol: options.symbol ?? 'BTCUSDT',
    side,
    position_mode: options.position_mode ?? 'one-way',
    margin_mode: options.margin_mode ?? 'isolated',
    quantity,
    entry_price: entry,
    mark_price: options.mark ?? entry,
    last_price: options.mark ?? entry,
    liquidation_price: side === 'LONG' ? (options.liquidation ?? 50) : (options.liquidation ?? 150),
    observed_at: options.observed_at ?? iso(),
    source: 'test-fixture',
  };
}

export function policy(options = {}) {
  const side = options.side ?? 'LONG';
  return buildExitPolicyV1({
    policy_id: options.policy_id ?? 'POL-1',
    symbol: options.symbol ?? 'BTCUSDT',
    side,
    position_mode: options.position_mode ?? 'one-way',
    margin_mode: options.margin_mode ?? 'isolated',
    entry_reference_price: options.entry ?? 100,
    initial_risk: options.initial_risk ?? 10,
    initial_stop_price: options.initial_stop ?? (side === 'LONG' ? 90 : 110),
    planned_quantity: options.planned_quantity ?? 2,
    initial_target_r: options.initial_target_r ?? 3,
    first_tp_fraction: options.first_tp_fraction ?? 0.5,
    trailing_mode: options.trailing_mode ?? 'exchange_native',
    fallback_mode: options.fallback_mode ?? 'deterministic_ratchet',
    ratchet_step_r: options.ratchet_step_r ?? 1.5,
    liquidation_buffer_pct: options.liquidation_buffer_pct ?? 0.02,
    stress_slippage_bps: options.stress_slippage_bps ?? 30,
    ai_required_for_entry: options.ai_required_for_entry ?? true,
    created_at: iso(),
    provenance_ref: options.provenance_ref ?? 'fixture://issue-260',
  });
}

export function proposal(options = {}) {
  return {
    proposal_id: options.proposal_id ?? 'AI-1',
    policy_id: options.policy_id ?? 'POL-1',
    policy_version: 1,
    actor: 'nexus',
    observed_at: options.observed_at ?? iso(),
    target_state: options.target_state ?? 'RUNNER_ARMING',
    stop_price: options.stop_price ?? null,
    target_r: options.target_r ?? null,
    remaining_quantity: options.remaining_quantity ?? null,
    provider: options.provider ?? 'groq-free',
    rationale: options.rationale ?? 'fixture proposal',
    trend_valid: options.trend_valid ?? true,
    structure_valid: options.structure_valid ?? true,
    liquidity_ok: options.liquidity_ok ?? true,
  };
}

export const load = () => import('../src/protection/index.mts');

export async function setup(options = {}) {
  const lib = await load();
  const pol = policy(options.policy ?? {});
  const snap = snapshot({ ...(options.snapshot ?? {}), side: pol.side,
    position_mode: pol.position_mode, margin_mode: pol.margin_mode });
  const adapter = new lib.SimulatedFuturesAdapter({
    position: snap, filters: options.filters ?? FILTERS,
    faults: options.faults ?? {}, now: () => NOW_MS,
  });
  const storage = new lib.MemoryStorage();
  const system = lib.createProtectionSystem({
    adapter, storage, filters: options.filters ?? FILTERS, now: () => NOW_MS, policy: pol,
  });
  system.engine.boot(pol);
  return { ...lib, ...system, adapter, storage, policy: pol, snapshot: snap,
    filters: options.filters ?? FILTERS };
}
