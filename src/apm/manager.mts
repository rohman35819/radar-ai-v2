/**
 * Autonomous Position Manager orchestrator (Divisi 03).
 *
 * APM owns the position universe, lease and reconciliation loop. It reuses the
 * merged PR #279 ProtectionEngine, RiskValidator, Watchdog and ExchangeAdapter:
 * no second risk engine, no second scheduler, no withdrawal path. Every risky
 * action fails closed when discovery, read-back, lease or validation is not
 * healthy. Live execution remains OFF at the adapter boundary.
 */
import type { AuditEvent, ExitPolicyV1, PositionSnapshot, ProtectionRecord } from '../protection/contracts.mts';
import { DurableStateStore } from '../protection/durable-store.mts';
import type { ExchangeAdapter } from '../protection/exchange-adapter.mts';
import { ProtectionEngine } from '../protection/protection-engine.mts';
import type { ProtectionResult } from '../protection/protection-engine.mts';
import { Watchdog } from '../protection/watchdog.mts';
import { buildExitPolicyV1 } from '../protection/exit-policy.mts';
import type { AiProposal } from '../protection/exit-policy.mts';
import type { LeaseCapableStore } from '../protection/leased-worker.mts';
import type { LeaseGrant } from '../protection/sql-protection-store.mts';
import { MemoryLeaseStore } from './lease-store.mts';
import { discoverPositions } from './discovery.mts';
import type {
  ApmCycleReport, ApmPlan, ApmPositionStatus, DiscoveredPosition, DiscoveryResult, PositionOrigin,
} from './contracts.mts';
import { isApmPlan } from './contracts.mts';

export interface ApmConfig {
  readonly adapter: ExchangeAdapter;
  readonly plans: readonly ApmPlan[];
  readonly symbols: readonly string[];
  /** SQL-backed store in production; MemoryLeaseStore by default for drills. */
  readonly store?: LeaseCapableStore;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly interval_ms?: number;
  readonly worker_id?: string;
  readonly lease_seconds?: number;
  readonly max_failures?: number;
  readonly aiProvider?: () => Promise<AiProposal | null>;
  readonly ai_every_n_cycles?: number;
  readonly max_data_age_ms?: number;
}

interface ManagedPosition {
  readonly key: string;
  readonly origin: PositionOrigin;
  readonly policy: ExitPolicyV1;
  readonly engine: ProtectionEngine;
  readonly store: DurableStateStore;
  readonly watchdog: Watchdog;
  readonly filtersStep: number;
  plan: ApmPlan;
  snapshot: PositionSnapshot;
  lease: LeaseGrant | null;
  lastTickAt: string;
  failures: number;
  reasons: string[];
  needsReconcile: boolean;
}

interface ReconcileOutcome {
  readonly blocked: boolean;
  readonly reasons: readonly string[];
  readonly cancelled: readonly string[];
}

/** Build a multi-rung TP ladder + runner policy from an approved plan. */
export function policyFromPlan(plan: ApmPlan): ExitPolicyV1 {
  if (!isApmPlan(plan)) throw new Error('INVALID_APM_PLAN');
  const first = plan.tp_ladder[0];
  if (!first) throw new Error('INVALID_APM_PLAN');
  const base = buildExitPolicyV1({
    policy_id: plan.plan_id, symbol: plan.symbol, side: plan.side,
    position_mode: plan.position_mode, margin_mode: plan.margin_mode,
    entry_reference_price: plan.entry_reference_price, initial_risk: plan.initial_risk,
    initial_stop_price: plan.initial_stop_price, planned_quantity: plan.planned_quantity,
    initial_target_r: first.r_multiple,
    first_tp_fraction: first.fraction_of_original,
    runner_fraction: plan.runner_fraction,
    ai_required_for_entry: plan.ai_required_for_entry ?? false,
    created_at: new Date().toISOString(), provenance_ref: plan.provenance_ref,
  });
  const ladder = plan.tp_ladder.map((leg) => ({
    role: 'take_profit' as const,
    r_multiple: leg.r_multiple,
    fraction_of_original: leg.fraction_of_original,
    trigger_price: plan.side === 'LONG'
      ? plan.entry_reference_price + leg.r_multiple * plan.initial_risk
      : plan.entry_reference_price - leg.r_multiple * plan.initial_risk,
  }));
  return { ...base, ladder, initial_target_r: first.r_multiple };
}

export class AutonomousPositionManager {
  private readonly config: ApmConfig;
  private readonly now: () => number;
  private readonly store: LeaseCapableStore;
  private readonly managed = new Map<string, ManagedPosition>();
  private readonly processed = new Set<string>();
  private readonly cancelled = new Set<string>();
  private readonly workerId: string;
  private readonly leaseSeconds: number;
  private readonly maxFailures: number;
  private discovery: DiscoveryResult = { positions: [], issues: [] };
  private cycleNumber = 0;
  private halted = false;
  private stopped = false;
  /** Adoption failures must reach ApmCycleReport.reasons, not only discovery. */
  private pendingAdoptionFailures: string[] = [];

  constructor(config: ApmConfig) {
    for (const plan of config.plans) if (!isApmPlan(plan)) throw new Error('INVALID_APM_PLAN');
    this.config = config;
    this.now = config.now ?? Date.now;
    this.store = config.store ?? new MemoryLeaseStore(this.now);
    this.workerId = config.worker_id ?? 'apm-worker';
    this.leaseSeconds = config.lease_seconds ?? 60;
    this.maxFailures = config.max_failures ?? 3;
    if (!Number.isInteger(this.leaseSeconds) || this.leaseSeconds < 15 || this.leaseSeconds > 300) {
      throw new Error('LEASE_SECONDS_OUT_OF_RANGE');
    }
  }

  async discover(): Promise<DiscoveryResult> {
    this.discovery = await discoverPositions({ adapter: this.config.adapter, plans: this.config.plans,
      symbols: this.config.symbols, now: this.now,
      ...(this.config.max_data_age_ms ? { max_data_age_ms: this.config.max_data_age_ms } : {}) });
    return this.discovery;
  }

  /** Adopt discovered planned positions; manual positions are never auto-managed. */
  async adopt(): Promise<readonly string[]> {
    if (this.discovery.positions.length === 0) await this.discover();
    const adopted: string[] = [];
    for (const found of this.discovery.positions) {
      if (found.origin !== 'planned' || found.plan_id === null
        || found.issues.some((i) => i !== 'NO_OPEN_POSITION')) continue;
      if (this.managed.has(found.position_key)) continue;
      const plan = this.config.plans.find((p) => p.plan_id === found.plan_id);
      if (!plan) continue;
      let state: ManagedPosition;
      try {
        state = await this.createManaged(found, plan);
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        const persistenceCode = message.match(/^PERSISTENCE_[A-Z_]+/)?.[0];
        const code = persistenceCode ?? 'POSITION_ADOPTION_FAILED';
        this.pendingAdoptionFailures.push(code);
        this.discovery = { ...this.discovery, issues: [...this.discovery.issues, {
          symbol: found.snapshot.symbol, code, detail: DurableStateStore.safeReason(error),
        }] };
        continue;
      }
      this.managed.set(found.position_key, state);
      adopted.push(found.position_key);
      const result = await state.engine.install(state.policy, found.snapshot);
      if (result.ok) {
        // APM checks exchange truth before letting the engine reconcile: a
        // stray manual order must be reported, not silently adopted.
        const observed = await this.reconcileOrders(state, found.snapshot);
        state.reasons = [...observed.reasons];
        state.needsReconcile = observed.blocked;
        if (!observed.blocked) {
          const verified = await state.watchdog.tickOnce();
          state.needsReconcile = !verified.ok;
          if (!verified.ok) state.reasons.push(...verified.reasons);
        }
      }
      if (!result.ok) {
        state.reasons = [...result.reasons];
        state.failures += 1;
        if (state.failures >= this.maxFailures) {
          state.engine.killSwitch(true);
          state.reasons = [...state.reasons, 'CIRCUIT_OPEN'];
        }
      }
    }
    if (adopted.length > 0) {
      try { await this.store.flush(); }
      catch (error) {
        const summary = `FLUSH_FAILED:${DurableStateStore.safeReason(error)}`;
        for (const key of adopted) {
          const managed = this.managed.get(key);
          // Engage the per-position kill switch before any best-effort write.
          managed?.engine.killSwitch(true);
          try {
            await this.store.deadLetter(key, 'FLUSH_FAILED', summary,
              JSON.stringify(managed?.engine.getState() ?? null));
          } catch {
            this.pendingAdoptionFailures.push('DEAD_LETTER_FAILED');
          }
        }
      }
    }
    return adopted;
  }

  /** One deterministic cycle for every managed position. */
  async cycle(): Promise<ApmCycleReport> {
    const adoptionFailures = this.pendingAdoptionFailures;
    this.pendingAdoptionFailures = [];
    if (this.halted || this.stopped) {
      return { ok: false, cycle: this.cycleNumber, processed: [],
        reasons: [...adoptionFailures, 'MANAGER_HALTED'] };
    }
    this.cycleNumber += 1;
    const processed: string[] = [];
    const reasons: string[] = [...adoptionFailures];
    for (const [key, state] of this.managed) {
      const taskKey = `${key}|${this.cycleNumber}`;
      if (this.processed.has(taskKey)) { reasons.push('DUPLICATE_TASK'); continue; }
      this.processed.add(taskKey);
      if (this.processed.size > 500) this.processed.delete(this.processed.values().next().value as string);
      processed.push(key);
      reasons.push(...await this.tickPosition(key, state));
    }
    return { ok: reasons.length === 0, cycle: this.cycleNumber, processed, reasons };
  }

  /** Full discovery + adoption + cycle; used by the explicit runtime loop. */
  async runOnce(): Promise<ApmCycleReport> {
    await this.discover();
    await this.adopt();
    return this.cycle();
  }

  async run(): Promise<void> {
    this.stopped = false;
    while (!this.stopped && !this.halted) {
      const report = await this.runOnce();
      const interval = this.config.interval_ms ?? 1000;
      const persistenceFailure = report.reasons.some((reason) =>
        /^PERSISTENCE_[A-Z_]+/.test(reason) || reason.startsWith('FLUSH_FAILED')
        || reason === 'DEAD_LETTER_FAILED');
      const wait = persistenceFailure ? Math.min(60000, interval * 2) : interval;
      if (this.config.sleep) await this.config.sleep(wait);
      else await new Promise<void>((resolve) => setTimeout(resolve, wait));
    }
  }

  markReconnect(): void {
    for (const state of this.managed.values()) {
      state.watchdog.markReconnect();
      state.needsReconcile = true;
    }
  }

  setQuota(available: boolean, provider: string | null = null): void {
    for (const state of this.managed.values()) state.engine.setQuota(available, provider);
  }

  async submitAiProposalDetailed(proposal: AiProposal, positionKey?: string): Promise<ProtectionResult> {
    if (this.halted) return { ok: false, state: 'SAFE_MODE', protected: false, protected_quantity: 0,
      reasons: ['MANAGER_HALTED'], acknowledged: [], audit: null };
    const target = positionKey ? this.managed.get(positionKey)
      : [...this.managed.values()].find((s) => s.policy.policy_id === proposal.policy_id);
    if (!target) return { ok: false, state: 'SAFE_MODE', protected: false, protected_quantity: 0,
      reasons: ['NO_MANAGED_POSITION'], acknowledged: [], audit: null };
    return target.engine.proposeAiUpdate(proposal);
  }

  async submitAiProposal(proposal: AiProposal, positionKey?: string): Promise<boolean> {
    return (await this.submitAiProposalDetailed(proposal, positionKey)).ok;
  }

  killSwitch(active: boolean): void {
    this.halted = active;
    for (const state of this.managed.values()) state.engine.killSwitch(active);
  }

  pause(reason: string): void {
    this.halted = true;
    for (const state of this.managed.values()) state.engine.pause(reason);
  }

  resume(): void {
    this.halted = false;
    for (const state of this.managed.values()) {
      state.engine.killSwitch(false);
      state.engine.resume();
      state.needsReconcile = true;
    }
  }

  status(): readonly ApmPositionStatus[] {
    return [...this.managed.entries()].map(([key, state]) => {
      const record = state.engine.getState();
      const actual = state.snapshot.quantity;
      const protectedQuantity = record?.protected_for_quantity ?? 0;
      const health: ApmPositionStatus['health'] = state.reasons.includes('LEASE_LOST')
        || record?.kill_switch === true ? 'halted'
        : state.failures >= this.maxFailures || record?.paused === true || record?.state === 'SAFE_MODE' ? 'degraded'
          : protectedQuantity + state.filtersStep < actual ? 'unprotected' : 'ok';
      return { position_key: key, origin: state.origin,
        state: record?.state ?? 'NOT_ADOPTED', protected: record ? record.acknowledged.length > 0 : false,
        protected_quantity: protectedQuantity, actual_quantity: actual, health,
        leased: state.lease !== null, reasons: [...state.reasons],
        last_tick_at: state.lastTickAt, audit_count: record?.audit.length ?? 0 };
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    // Flush before releasing the lease. After release the store still requires
    // a fence (leaseRequired) but has no live grant, so a post-release flush
    // would reject every queued write and lose state on restart.
    try {
      await this.store.flush();
    } catch (error) {
      this.halted = true;
      for (const state of this.managed.values()) state.engine.killSwitch(true);
      this.pendingAdoptionFailures.push(`FLUSH_FAILED:${DurableStateStore.safeReason(error)}`);
    }
    for (const [key, state] of this.managed) {
      state.watchdog.stop();
      if (state.lease) await this.store.release(key, this.workerId, state.lease.token);
      state.lease = null;
    }
  }

  private async createManaged(found: DiscoveredPosition, plan: ApmPlan): Promise<ManagedPosition> {
    const policy = policyFromPlan(plan);
    // Hydrate the authoritative checkpoint before the engine can create or
    // mutate a record. A database read failure must block adoption.
    let loaded: ProtectionRecord | null;
    try { loaded = await this.store.load(found.position_key); }
    catch (error) {
      throw new Error(`PERSISTENCE_LOAD_FAILED:${DurableStateStore.safeReason(error)}`);
    }
    const filters = await this.config.adapter.readFilters(found.snapshot.symbol);
    const store = new DurableStateStore(this.store);
    const engine = new ProtectionEngine({ adapter: this.config.adapter, store, filters, now: this.now });
    if (loaded === null && this.store.initialize) {
      // SQL lease rows are keyed by positions, so bootstrap the validated
      // checkpoint before claim_position can succeed for a genuinely new key.
      const initial = engine.boot(policy);
      let initialized: boolean;
      try { initialized = await this.store.initialize(found.position_key, initial); }
      catch (error) {
        throw new Error(`PERSISTENCE_INITIALIZE_FAILED:${DurableStateStore.safeReason(error)}`);
      }
      if (!initialized) {
        const raced = await this.store.load(found.position_key);
        if (!raced) throw new Error('PERSISTENCE_INITIALIZE_CONFLICT');
        engine.restore(found.position_key);
      }
    }
    const watchdog = new Watchdog({ engine, adapter: this.config.adapter, policy, key: found.position_key,
      now: this.now, ...(this.config.sleep ? { sleep: this.config.sleep } : {}) });
    watchdog.start();
    const lease = await this.store.claim(found.position_key, this.workerId, this.leaseSeconds, this.now());
    const state: ManagedPosition = { key: found.position_key, origin: found.origin, policy, engine, store,
      watchdog, filtersStep: filters.step_size, plan, snapshot: found.snapshot, lease,
      lastTickAt: new Date(this.now()).toISOString(), failures: 0, reasons: [], needsReconcile: true };
    if (!lease) {
      engine.killSwitch(true);
      state.reasons.push('LEASE_CLAIM_FAILED');
      state.failures = this.maxFailures;
    }
    return state;
  }

  private async tickPosition(key: string, state: ManagedPosition): Promise<string[]> {
    let reasons: string[];
    try {
      reasons = await this.tickPositionUnsafe(key, state);
    } catch (error) {
      const summary = `TICK_FAILED:${DurableStateStore.safeReason(error)}`;
      state.engine.enterSafeMode('TICK_FAILED');
      state.reasons = [summary];
      reasons = [summary];
    }
    // Persist every path, including stale data, exchange outages, lost leases,
    // closed positions and blocked reconciliation. A return is never a skipped flush.
    try {
      await this.store.flush();
    } catch (error) {
      const summary = `FLUSH_FAILED:${DurableStateStore.safeReason(error)}`;
      // Fail closed first: dead-letter is best-effort and may itself fail.
      state.engine.killSwitch(true);
      try {
        await this.store.deadLetter(key, 'FLUSH_FAILED', summary,
          JSON.stringify(state.engine.getState()));
      } catch {
        state.reasons.push('DEAD_LETTER_FAILED');
        reasons.push('DEAD_LETTER_FAILED');
      }
      state.reasons = [...state.reasons, summary];
      reasons = [...reasons, summary];
    }
    return reasons;
  }

  private async tickPositionUnsafe(key: string, state: ManagedPosition): Promise<string[]> {
    const reasons: string[] = [];
    state.reasons = [];
    state.lastTickAt = new Date(this.now()).toISOString();
    if (state.lease && !(await this.store.heartbeat(key, this.workerId, state.lease.token, this.leaseSeconds))) {
      state.engine.killSwitch(true);
      state.lease = null;
      state.reasons.push('LEASE_LOST');
      return ['LEASE_LOST'];
    }
    let snapshot: PositionSnapshot;
    try { snapshot = await this.config.adapter.readPosition(state.plan.symbol, state.policy.side); }
    catch (error) {
      state.engine.enterSafeMode('EXCHANGE_UNAVAILABLE');
      state.failures += 1;
      state.reasons.push(`EXCHANGE_UNAVAILABLE:${DurableStateStore.safeReason(error)}`);
      return state.reasons;
    }
    const seen = Date.parse(snapshot.observed_at);
    if (!Number.isFinite(seen) || this.now() - seen > (this.config.max_data_age_ms ?? 15000)) {
      state.engine.enterSafeMode('STALE_POSITION_SNAPSHOT');
      state.reasons.push('STALE_POSITION_SNAPSHOT');
      return state.reasons;
    }
    state.snapshot = snapshot;
    const record = state.engine.getState();
    if (record && snapshot.quantity <= 0) {
      state.reasons.push('POSITION_CLOSED_NO_ACTION');
      return state.reasons;
    }
    if (record && Math.abs(snapshot.quantity - record.protected_for_quantity) >= state.filtersStep
      && record.acknowledged.length > 0) {
      const resized = await state.engine.onPartialFill(snapshot);
      if (!resized.ok) state.reasons.push(...resized.reasons);
    }

    const reconcile = await this.reconcileOrders(state, snapshot);
    state.reasons.push(...reconcile.reasons);
    if (reconcile.blocked || state.needsReconcile) {
      if (state.reasons.includes('UNKNOWN_ORDER_BLOCKS_RISK_ACTIONS')) {
        // An unrecognised order is never adopted or cancelled by APM; risky
        // actions stop until a human resolves it against exchange truth.
        state.engine.enterSafeMode('UNKNOWN_ORDER');
        state.needsReconcile = true;
      } else {
        const result = await state.engine.reconcile();
        if (!result.ok) state.reasons.push(...result.reasons);
        else { state.needsReconcile = false; state.failures = 0; }
      }
      return state.reasons;
    }

    const tick = await state.watchdog.tickOnce();
    if (!tick.ok) {
      state.failures += 1;
      state.reasons.push(...tick.reasons);
      if (state.failures >= this.maxFailures) state.reasons.push('CIRCUIT_OPEN');
    } else {
      state.failures = 0;
    }

    const every = this.config.ai_every_n_cycles ?? 3;
    if (this.config.aiProvider && this.cycleNumber % every === 0 && state.engine.getState()?.quota_available) {
      try {
        const proposal = await this.config.aiProvider();
        if (proposal && !(await this.submitAiProposal(proposal, key))) state.reasons.push('AI_PROPOSAL_REJECTED');
      } catch (error) {
        state.reasons.push(`AI_PROVIDER_UNAVAILABLE:${DurableStateStore.safeReason(error)}`);
        state.engine.setQuota(false, null);
      }
    }

    return state.reasons;
  }

  /** Exchange read-back is authority; unknown or duplicate orders block risk changes. */
  private async reconcileOrders(state: ManagedPosition, snapshot: PositionSnapshot): Promise<ReconcileOutcome> {
    let open;
    try { open = await this.config.adapter.readOpenOrders(snapshot.symbol); }
    catch (error) {
      return { blocked: true, reasons: [`READBACK_UNAVAILABLE:${DurableStateStore.safeReason(error)}`], cancelled: [] };
    }
    const record = state.engine.getState();
    const known = new Set<string>([
      ...(record?.acknowledged ?? []).map((o) => o.client_order_id),
      ...(record?.desired ?? []).map((i) => i.client_order_id),
    ]);
    const reasons: string[] = [];
    const unknown = open.filter((o) => !known.has(o.client_order_id));
    if (unknown.length > 0) reasons.push('UNKNOWN_ORDER_BLOCKS_RISK_ACTIONS');
    const groups = new Map<string, typeof open>();
    for (const order of open) {
      const id = `${order.role}|${order.trigger_price}|${order.quantity}|${order.position_side ?? 'one-way'}`;
      groups.set(id, [...(groups.get(id) ?? []), order]);
    }
    const cancelled: string[] = [];
    for (const [id, orders] of groups) {
      if (orders.length < 2) continue;
      const keeper = orders.find((o) => known.has(o.client_order_id)) ?? orders[0];
      if (!keeper) continue;
      for (const order of orders) {
        if (order.client_order_id === keeper.client_order_id) continue;
        const cancelKey = `${state.key}|cancel|${order.client_order_id}`;
        if (this.cancelled.has(cancelKey)) continue;
        this.cancelled.add(cancelKey);
        const ack = await this.config.adapter.cancel(order.order_id, order.client_order_id, snapshot.symbol);
        if (ack.status === 'accepted') cancelled.push(order.client_order_id);
        else reasons.push('DUPLICATE_CANCEL_NOT_ACKED');
      }
      reasons.push(`DUPLICATE_ORDERS:${id}`);
    }
    const hasStop = open.some((o) => o.role === 'stop_loss' && o.status === 'NEW');
    if (!hasStop) reasons.push('NO_ACKNOWLEDGED_COVERAGE');
    return { blocked: unknown.length > 0 || !hasStop, reasons, cancelled };
  }
}
