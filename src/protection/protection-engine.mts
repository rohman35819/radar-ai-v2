/**
 * Protection Engine (Divisi 04/06) — deterministic, exchange-native first.
 *
 * Invariants:
 *  - A position is never reported protected before exchange acknowledgement
 *    AND read-back verification of the actual filled quantity.
 *  - Replacement protection is acknowledged before the old order is cancelled.
 *  - On any rejection/timeout/stale data the previously acknowledged order stays.
 *  - New entries are blocked unless protection is verified and the AI gate
 *    (if required by the stored policy) is available from a free provider.
 *  - No module in this file can place a live order: the adapter enforces the
 *    testnet/mock environment guard.
 */
import { createHash } from 'node:crypto';
import type {
  AuditEvent, ExchangeAck, ExitPolicyV1, IdempotencyRecord, PositionSnapshot,
  ProtectionIntent, ProtectionRecord, ProtectionState, ProtectiveOrderSnapshot,
} from './contracts.mts';
import { isExchangeAck, isExitPolicyV1, positionKey } from './contracts.mts';
import { quantizePrice, quantizeQuantity, liquidationSafe } from './filters.mts';
import { deterministicStop, initialStopForFill, legQuantity, runnerConditionsValid } from './exit-policy.mts';
import { validateProtectionChange, isApprovedFreeProvider } from './risk-validator.mts';
import { reduceIntent } from './exchange-adapter.mts';
import type { ExchangeAdapter } from './exchange-adapter.mts';
import type { SymbolFilters } from './contracts.mts';
import { DurableStateStore } from './durable-store.mts';
import type { AiProposal } from './exit-policy.mts';

export interface ProtectionResult {
  readonly ok: boolean;
  readonly state: ProtectionState;
  readonly protected: boolean;
  readonly protected_quantity: number;
  readonly reasons: readonly string[];
  readonly acknowledged: readonly ProtectiveOrderSnapshot[];
  readonly audit: AuditEvent | null;
}

export interface EngineConfig {
  readonly adapter: ExchangeAdapter;
  readonly store: DurableStateStore;
  readonly filters: SymbolFilters;
  readonly now: () => number;
  readonly backoff_ms?: number;
  readonly pending_idempotency_ttl_ms?: number;
}

const PROTECTED_STATES: readonly ProtectionState[] = [
  'FIXED_PROTECTED', 'RUNNER_ARMING', 'RUNNER_ACTIVE', 'FAILSAFE_MANAGEMENT', 'EXIT_PENDING_RECONCILIATION',
];
const EPS = 1e-9;

/** Collision-resistant client order ID (SHA-256, truncated below Binance's 36-char limit). */
function clientHash(input: string): string { return createHash('sha256').update(input).digest('hex').slice(0, 24); }

function bestStop(orders: readonly ProtectiveOrderSnapshot[], side: 'LONG' | 'SHORT'): ProtectiveOrderSnapshot | null {
  const stops = orders.filter((o) => o.role !== 'take_profit' && o.status === 'NEW'
    && (o.reduce_only || o.close_position));
  if (stops.length === 0) return null;
  return stops.reduce((best, current) => side === 'LONG'
    ? (current.trigger_price > best.trigger_price ? current : best)
    : (current.trigger_price < best.trigger_price ? current : best));
}

/** Read-back must match the full semantic intent, not just the client ID. */
export function matchesIntent(order: ProtectiveOrderSnapshot, intent: ProtectionIntent): boolean {
  return order.client_order_id === intent.client_order_id
    && order.quantity >= intent.quantity - EPS
    && Math.abs(order.trigger_price - intent.trigger_price) < EPS
    && order.reduce_only === intent.reduce_only
    && order.close_position === intent.close_position
    && order.position_side === intent.position_side
    && order.working_type === intent.working_type;
}

export function isProtected(record: ProtectionRecord): boolean {
  if (!PROTECTED_STATES.includes(record.state)) return false;
  if (record.protected_for_quantity <= 0) return false;
  const stop = record.acknowledged.find((o) => o.role !== 'take_profit' && o.status === 'NEW'
    && (o.reduce_only || o.close_position)
    && o.quantity >= record.protected_for_quantity - EPS);
  return stop !== undefined;
}

export class ProtectionEngine {
  private record: ProtectionRecord | null = null;
  private readonly config: EngineConfig;
  private readonly backoffMs: number;
  private readonly pendingTtlMs: number;
  private counter = 0;

  constructor(config: EngineConfig) {
    const capabilities = config.adapter.capabilities();
    if (String(capabilities.environment) === 'live' || capabilities.paper_only !== true
      || !['mock-futures', 'binance-usd-m-futures'].includes(capabilities.venue)) {
      throw new Error('ADAPTER_NOT_ALLOWED_FOR_PROTECTION_ENGINE');
    }
    this.config = config;
    this.backoffMs = config.backoff_ms ?? 30000;
    this.pendingTtlMs = config.pending_idempotency_ttl_ms ?? 60000;
  }

  /** External callers never receive a mutable reference to internal state. */
  private view(record: ProtectionRecord | null): ProtectionRecord | null {
    return record === null ? null : JSON.parse(JSON.stringify(record)) as ProtectionRecord;
  }

  getState(): ProtectionRecord | null { return this.view(this.record); }
  private iso(): string { return new Date(this.config.now()).toISOString(); }
  private nextId(prefix: string): string { this.counter += 1; return `${prefix}-${this.config.now()}-${this.counter}`; }

  /** Load durable state, or start a new record for a new position. */
  boot(policy: ExitPolicyV1): ProtectionRecord {
    if (!isExitPolicyV1(policy)) throw new Error('INVALID_EXIT_POLICY');
    const key = positionKey(policy.symbol, policy.side, policy.position_mode);
    // Existing-but-corrupt state must never be silently replaced with an empty record.
    const loaded = this.config.store.has(key) ? this.config.store.loadOrThrow(key) : null;
    if (loaded && loaded.policy !== null && loaded.policy.policy_id !== policy.policy_id) {
      const unsafe = this.emptyRecord(key, policy);
      this.record = unsafe;
      this.emit('boot_policy_mismatch', 'rejected', ['DURABLE_POLICY_ID_MISMATCH'], 'system', null, null);
      return this.view(this.record) as ProtectionRecord;
    }
    this.record = loaded ?? this.emptyRecord(key, policy);
    return this.view(this.record) as ProtectionRecord;
  }

  /** Restore a stored record without supplying a policy (worker restart). */
  restore(key: string): ProtectionRecord {
    const loaded = this.config.store.loadOrThrow(key);
    this.record = loaded;
    return this.view(loaded) as ProtectionRecord;
  }

  private emptyRecord(key: string, policy: ExitPolicyV1 | null): ProtectionRecord {
    return { schema_version: 1, position_key: key, state: 'ENTRY_PENDING_PROTECTION', policy,
      protected_for_quantity: 0, desired: [], acknowledged: [], idempotency: {},
      quota_available: true, ai_provider: null, kill_switch: false, paused: false,
      consecutive_failures: 0, circuit_open_until_ms: 0,
      last_heartbeat_at: this.iso(), last_reconcile_at: this.iso(), audit: [] };
  }

  private result(reasons: readonly string[] = [], audit: AuditEvent | null = null, ok = false): ProtectionResult {
    const r = this.record;
    const view = this.view(r);
    return { ok, state: view?.state ?? 'SAFE_MODE', protected: view ? isProtected(view) : false,
      protected_quantity: view?.protected_for_quantity ?? 0, reasons,
      acknowledged: view?.acknowledged ?? [], audit };
  }

  private emit(action: string, decision: 'accepted' | 'rejected' | 'no_action', reasons: readonly string[],
    actor: AuditEvent['actor'], to: ProtectionState | null, evidence: AuditEvent['evidence'],
    from: ProtectionState | null = null): AuditEvent {
    const r = this.requireRecord();
    const event: AuditEvent = {
      event_id: this.nextId('evt'), at: this.iso(), actor,
      state_from: from ?? r.state, state_to: to ?? r.state,
      policy_id: r.policy?.policy_id ?? null, request_id: this.nextId('req'),
      action, decision, reasons: [...reasons], evidence,
      provenance_ref: r.policy?.provenance_ref ?? 'none', redacted: true,
    };
    this.record = this.config.store.append(r, event);
    return event;
  }

  private requireRecord(): ProtectionRecord {
    if (!this.record) throw new Error('ENGINE_NOT_BOOTED');
    return this.record;
  }

  private policy(): ExitPolicyV1 {
    const policy = this.requireRecord().policy;
    if (!policy) throw new Error('NO_EXIT_POLICY');
    return policy;
  }

  private clientId(key: string): string { return `RDR${clientHash(key)}`; }

  private async readSnapshot(side: 'LONG' | 'SHORT'): Promise<PositionSnapshot> {
    return this.config.adapter.readPosition(this.policy().symbol, side);
  }

  private noteFailure(): void {
    const r = this.requireRecord();
    const failures = r.consecutive_failures + 1;
    this.record = { ...r, consecutive_failures: failures,
      circuit_open_until_ms: failures >= 3 ? this.config.now() + this.backoffMs : r.circuit_open_until_ms };
    this.config.store.save(this.record);
  }

  private noteSuccess(): void {
    const r = this.requireRecord();
    this.record = { ...r, consecutive_failures: 0, last_heartbeat_at: this.iso() };
    this.config.store.save(this.record);
  }

  private idempotency(key: string): IdempotencyRecord | undefined {
    return this.requireRecord().idempotency[key];
  }

  /** Submit once, then verify read-back before treating an ack as usable. */
  private async submitVerified(intent: ProtectionIntent): Promise<{
    ok: boolean; ack: ExchangeAck | null; order: ProtectiveOrderSnapshot | null; reasons: readonly string[]; duplicate: boolean;
  }> {
    const prior = this.idempotency(intent.client_order_id);
    if (prior?.status === 'completed' && prior.result_ack !== null) {
      let open: readonly ProtectiveOrderSnapshot[];
      try { open = await this.config.adapter.readOpenOrders(intent.symbol); }
      catch (error) {
        return { ok: false, ack: prior.result_ack, order: null,
          reasons: [`READBACK_UNAVAILABLE:${DurableStateStore.safeReason(error)}`], duplicate: true };
      }
      const found = open.find((o) => matchesIntent(o, intent)
        && (prior.result_ack?.order_id === null || o.order_id === prior.result_ack?.order_id));
      return { ok: found !== undefined, ack: prior.result_ack, order: found ?? null,
        reasons: found ? [] : ['COMPLETED_ORDER_MISSING_OR_SEMANTIC_MISMATCH'], duplicate: true };
    }
    if (prior?.status === 'pending') {
      const age = this.config.now() - Date.parse(prior.created_at);
      if (!Number.isFinite(age) || age <= this.pendingTtlMs) {
        return { ok: false, ack: null, order: null, reasons: ['IDEMPOTENCY_PENDING'], duplicate: true };
      }
      // Crash between "pending" and submit: resolve from exchange truth instead
      // of locking the key forever or blindly resubmitting a possible duplicate.
      let open: readonly ProtectiveOrderSnapshot[];
      try { open = await this.config.adapter.readOpenOrders(intent.symbol); }
      catch (error) {
        return { ok: false, ack: null, order: null,
          reasons: [`PENDING_RESOLVE_READBACK_UNAVAILABLE:${DurableStateStore.safeReason(error)}`], duplicate: true };
      }
      const found = open.find((o) => matchesIntent(o, intent));
      if (found) {
        this.record = DurableStateStore.markIdempotency(this.requireRecord(), intent.client_order_id,
          'completed', prior.result_ack, this.iso());
        this.config.store.save(this.record);
        return { ok: true, ack: prior.result_ack, order: found, reasons: [], duplicate: true };
      }
      this.record = DurableStateStore.markIdempotency(this.requireRecord(), intent.client_order_id,
        'failed', null, this.iso());
      this.config.store.save(this.record);
    }

    let r = this.requireRecord();
    this.record = DurableStateStore.markIdempotency(r, intent.client_order_id, 'pending', null, this.iso());
    this.config.store.save(this.record);
    let ack: ExchangeAck;
    try {
      ack = await this.config.adapter.submit(intent);
    } catch (error) {
      const reason = DurableStateStore.safeReason(error);
      // A transport error after request dispatch is ambiguous: the exchange may
      // have accepted the order even though the acknowledgement was lost. Keep
      // the idempotency key pending so recovery must read exchange truth before
      // any retry; never turn an unknown outcome into permission to resubmit.
      this.noteFailure();
      this.emit('submit_outcome_unknown', 'rejected', [reason, 'EXCHANGE_READBACK_REQUIRED'],
        'system', null, null);
      return { ok: false, ack: null, order: null, reasons: [reason, 'EXCHANGE_READBACK_REQUIRED'], duplicate: false };
    }
    if (!isExchangeAck(ack) || ack.status !== 'accepted' || ack.classification !== 'acknowledged') {
      this.record = DurableStateStore.markIdempotency(this.requireRecord(), intent.client_order_id, 'failed', ack, this.iso());
      this.noteFailure();
      this.emit('exchange_rejected', 'rejected', [ack.reason_code ?? 'UNKNOWN_REJECTION'], 'system', null,
        { order_id: ack.order_id, client_order_id: ack.client_order_id, classification: ack.classification,
          acknowledged_at: ack.observed_at });
      return { ok: false, ack, order: null, reasons: [ack.reason_code ?? 'UNKNOWN_REJECTION'], duplicate: false };
    }

    let open: readonly ProtectiveOrderSnapshot[];
    try { open = await this.config.adapter.readOpenOrders(intent.symbol); }
    catch (error) {
      // Ack confirmed, but read-back unavailable: retain idempotency as pending,
      // never report protection and never cancel the old order.
      return { ok: false, ack, order: null,
        reasons: [`READBACK_UNAVAILABLE:${DurableStateStore.safeReason(error)}`], duplicate: false };
    }
    const found = open.find((o) => matchesIntent(o, intent) && o.order_id === ack.order_id);
    if (!found) {
      this.record = DurableStateStore.markIdempotency(this.requireRecord(), intent.client_order_id, 'failed', ack, this.iso());
      this.noteFailure();
      this.emit('ack_readback_mismatch', 'rejected', ['EXCHANGE_ORDER_NOT_VISIBLE'], 'system', null,
        { order_id: ack.order_id, client_order_id: ack.client_order_id, classification: 'invalid', acknowledged_at: ack.observed_at });
      return { ok: false, ack, order: null, reasons: ['EXCHANGE_ORDER_NOT_VISIBLE'], duplicate: false };
    }
    r = this.requireRecord();
    this.record = DurableStateStore.markIdempotency(r, intent.client_order_id, 'completed', ack, this.iso());
    this.noteSuccess();
    return { ok: true, ack, order: found, reasons: [], duplicate: false };
  }

  private validatorInput(intent: ProtectionIntent, snapshot: PositionSnapshot, previousStop: number | null,
    actor: 'nexus' | 'watchdog' | 'system' | 'entry', targetState: ProtectionState | null,
    provider: string | null = null) {
    const r = this.requireRecord();
    return { policy: this.policy(), snapshot, intent, previous_stop: previousStop, actor, provider,
      quota_available: r.quota_available && (provider === null || isApprovedFreeProvider(provider, this.policy())),
      kill_switch: r.kill_switch, now_ms: this.config.now(), state: r.state, target_state: targetState,
      filters: this.config.filters };
  }

  /** New before cancel: never remove the old acknowledged protection early. */
  private async safeReplace(config: {
    intent: ProtectionIntent; old: ProtectiveOrderSnapshot | null; snapshot: PositionSnapshot;
    previousStop: number | null; actor: 'nexus' | 'watchdog' | 'system' | 'entry';
    provider?: string | null; targetState: ProtectionState | null; action: string;
  }): Promise<ProtectionResult> {
    const policy = this.policy();
    const check = validateProtectionChange(this.validatorInput(config.intent, config.snapshot, config.previousStop,
      config.actor, config.targetState, config.provider ?? null));
    if (!check.ok) {
      const audit = this.emit(config.action, 'rejected', check.reasons, config.actor, null, null);
      return this.result(check.reasons, audit);
    }
    const submitted = await this.submitVerified(config.intent);
    if (!submitted.ok || submitted.order === null) {
      const audit = this.emit(config.action, 'rejected', submitted.reasons, config.actor, null,
        submitted.ack ? { order_id: submitted.ack.order_id, client_order_id: submitted.ack.client_order_id,
          classification: submitted.ack.classification, acknowledged_at: submitted.ack.observed_at } : null);
      return this.result(submitted.reasons, audit);
    }

    const cancelReasons: string[] = [];
    let cancelOk = true;
    if (config.old) {
      let cancelAck: ExchangeAck;
      try { cancelAck = await this.config.adapter.cancel(config.old.order_id, config.old.client_order_id, policy.symbol); }
      catch (error) { cancelReasons.push(`OLD_CANCEL_ERROR:${DurableStateStore.safeReason(error)}`); cancelAck = {
        client_order_id: config.old.client_order_id, order_id: config.old.order_id, status: 'timeout',
        order_state: 'NEW', filled_quantity: 0, reason_code: 'CANCEL_ERROR', observed_at: this.iso(),
        classification: 'network_error' }; };
      if (cancelAck.status !== 'accepted') {
        cancelOk = false;
        cancelReasons.push(`OLD_CANCEL_NOT_ACKED:${cancelAck.reason_code ?? 'UNKNOWN'}`);
      }
    }

    const r = this.requireRecord();
    if (!cancelOk) {
      // Both orders are still live. Keep the old acknowledged order in state and
      // do NOT advance the state machine: reconciliation must resolve the duplicate.
      this.record = { ...r,
        acknowledged: [...r.acknowledged, submitted.order],
        desired: [...r.desired.filter((i) => i.client_order_id !== config.intent.client_order_id), config.intent] };
      this.config.store.save(this.record);
      const audit = this.emit(config.action, 'rejected', cancelReasons, config.actor, null,
        { order_id: submitted.ack?.order_id ?? null, client_order_id: config.intent.client_order_id,
          classification: 'acknowledged', acknowledged_at: submitted.ack?.observed_at ?? this.iso() });
      return this.result(cancelReasons, audit, false);
    }
    const acknowledged = [...r.acknowledged.filter((o) => config.old ? o.order_id !== config.old.order_id : true), submitted.order];
    const nextState = config.targetState ?? r.state;
    this.record = { ...r, acknowledged, state: nextState,
      // Coverage always tracks the ACTUAL remaining quantity: a partial fill
      // must shrink coverage, never retain a stop sized for a larger position.
      protected_for_quantity: config.intent.role === 'take_profit' ? r.protected_for_quantity
        : config.intent.quantity,
      desired: [...r.desired.filter((i) => i.client_order_id !== config.intent.client_order_id), config.intent] };
    this.config.store.save(this.record);
    const audit = this.emit(config.action, 'accepted', cancelReasons, config.actor, config.targetState,
      { order_id: submitted.ack?.order_id ?? null, client_order_id: config.intent.client_order_id,
        classification: 'acknowledged', acknowledged_at: submitted.ack?.observed_at ?? this.iso() });
    return this.result(cancelReasons, audit, true);
  }

  /** Install protection for the ACTUAL filled quantity after entry. */
  async install(policy: ExitPolicyV1, snapshotOverride?: PositionSnapshot): Promise<ProtectionResult> {
    if (!isExitPolicyV1(policy)) return this.result(['INVALID_EXIT_POLICY']);
    const key = positionKey(policy.symbol, policy.side, policy.position_mode);
    if (!this.record || this.record.position_key !== key) this.boot(policy);
    let snapshot: PositionSnapshot;
    try { snapshot = snapshotOverride ?? await this.readSnapshot(policy.side); }
    catch (error) {
      this.enterSafeMode('SNAPSHOT_UNAVAILABLE');
      return this.result([DurableStateStore.safeReason(error)]);
    }
    if (!Number.isFinite(snapshot.quantity) || snapshot.quantity <= 0) {
      const audit = this.emit('entry_blocked_no_fill', 'rejected', ['NO_CONFIRMED_FILL'], 'entry', null, null);
      return this.result(['NO_CONFIRMED_FILL'], audit);
    }
    const stopPrice = initialStopForFill(policy, snapshot.entry_price, this.config.filters);
    if (!liquidationSafe(policy, stopPrice, snapshot)) {
      const audit = this.emit('entry_blocked_liquidation_buffer', 'rejected', ['LIQUIDATION_BUFFER_UNSAFE'], 'entry', null, null);
      return this.result(['LIQUIDATION_BUFFER_UNSAFE'], audit);
    }
    const qty = quantizeQuantity(snapshot.quantity, this.config.filters);
    if (qty <= 0) return this.result(['STOP_QUANTITY_BELOW_STEP']);
    const stopIntent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|stop|0|${qty}|${stopPrice}`),
      policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
      role: 'stop_loss', quantity: qty, trigger_price: stopPrice, close_position: false, generation: 0,
      at: this.iso(), reason: 'initial_native_protection' });
    const stopResult = await this.safeReplace({ intent: stopIntent, old: null, snapshot, previousStop: null,
      actor: 'entry', targetState: 'FIXED_PROTECTED', action: 'install_initial_stop' });
    if (!stopResult.ok) return stopResult;

    const reasons: string[] = [];
    for (const leg of policy.ladder) {
      const legQty = legQuantity(policy, snapshot, leg.fraction_of_original, this.config.filters);
      if (legQty <= 0) { reasons.push('TP_LADDER_QUANTITY_BELOW_STEP'); continue; }
      const trigger = quantizePrice(leg.trigger_price, this.config.filters);
      const intent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|tp|0|${legQty}|${trigger}`),
        policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
        role: 'take_profit', quantity: legQty, trigger_price: trigger, close_position: false, generation: 0,
        at: this.iso(), reason: `partial_tp_${leg.r_multiple}R` });
      const outcome = await this.safeReplace({ intent, old: null, snapshot, previousStop: null,
        actor: 'system', targetState: null, action: 'install_partial_tp' });
      if (!outcome.ok) reasons.push(...outcome.reasons);
    }
    if (reasons.length > 0) this.emit('tp_ladder_incomplete', 'no_action', reasons, 'system', null, null);
    return this.result(reasons, null, true);
  }

  /** Re-size protection to the ACTUAL remaining quantity after partial fill. */
  async onPartialFill(snapshot: PositionSnapshot): Promise<ProtectionResult> {
    const policy = this.policy();
    const r = this.requireRecord();
    const stop = bestStop(r.acknowledged, policy.side);
    if (!stop) return this.result(['NO_ACKNOWLEDGED_STOP']);
    if (Math.abs(snapshot.quantity - r.protected_for_quantity) < this.config.filters.step_size) {
      return this.result([], null, true);
    }
    const qty = quantizeQuantity(snapshot.quantity, this.config.filters);
    if (qty <= 0) return this.result(['STOP_QUANTITY_BELOW_STEP']);
    const intent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|stop|${r.desired.length + 1}|${qty}|${stop.trigger_price}`),
      policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
      role: 'stop_loss', quantity: qty, trigger_price: stop.trigger_price, close_position: false,
      generation: r.desired.length + 1, at: this.iso(), reason: 'partial_fill_resize',
      replace_of_order_id: stop.order_id });
    const outcome = await this.safeReplace({ intent, old: stop, snapshot, previousStop: stop.trigger_price,
      actor: 'system', targetState: null, action: 'resize_stop_for_partial_fill' });
    if (!outcome.ok) return outcome;
    for (const tp of r.acknowledged.filter((o) => o.role === 'take_profit' && o.quantity > qty + EPS)) {
      const capped = quantizeQuantity(qty, this.config.filters);
      if (capped <= 0) continue;
      const tpIntent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|tp|${r.desired.length + 2}|${capped}|${tp.trigger_price}`),
        policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
        role: 'take_profit', quantity: capped, trigger_price: tp.trigger_price, close_position: false,
        generation: r.desired.length + 2, at: this.iso(), reason: 'partial_fill_tp_cap', replace_of_order_id: tp.order_id });
      await this.safeReplace({ intent: tpIntent, old: tp, snapshot, previousStop: stop.trigger_price,
        actor: 'system', targetState: null, action: 'cap_tp_to_remaining' });
    }
    return outcome;
  }

  /** AI proposal is advisory only. Rejections leave the old order untouched. */
  async proposeAiUpdate(proposal: AiProposal): Promise<ProtectionResult> {
    const policy = this.policy();
    const r = this.requireRecord();
    if (proposal.policy_id !== policy.policy_id || proposal.policy_version !== 1) return this.result(['PROPOSAL_POLICY_MISMATCH']);
    if (r.paused) {
      const audit = this.emit('ai_update_blocked_pending_reconcile', 'rejected', ['RECONCILE_REQUIRED_BEFORE_AI_CHANGE'], 'nexus', null, null);
      return this.result(['RECONCILE_REQUIRED_BEFORE_AI_CHANGE'], audit);
    }
    if (!r.quota_available) {
      const audit = this.emit('ai_update_blocked_quota', 'rejected', ['AI_QUOTA_EXHAUSTED'], 'nexus', null, null);
      return this.result(['AI_QUOTA_EXHAUSTED'], audit);
    }
    if (!isApprovedFreeProvider(proposal.provider, policy)) {
      const audit = this.emit('ai_update_blocked_provider', 'rejected', ['PAID_OR_UNAPPROVED_PROVIDER_BLOCKED'], 'nexus', null, null);
      return this.result(['PAID_OR_UNAPPROVED_PROVIDER_BLOCKED'], audit);
    }
    const proposalAt = Date.parse(proposal.observed_at);
    if (!Number.isFinite(proposalAt)) return this.result(['PROPOSAL_TIMESTAMP_INVALID']);
    if (proposalAt > this.config.now() + 1000) return this.result(['PROPOSAL_FROM_FUTURE']);
    if (this.config.now() - proposalAt > policy.safety.max_data_age_ms) return this.result(['PROPOSAL_STALE']);
    if (proposal.target_state === 'RUNNER_ACTIVE') {
      const total = policy.ladder.reduce((sum, leg) => sum + leg.fraction_of_original, 0);
      if (total >= 1 - EPS) return this.result(['RUNNER_REQUIRES_PARTIAL_TP']);
      let snapshot: PositionSnapshot;
      try { snapshot = await this.readSnapshot(policy.side); }
      catch (error) { this.enterSafeMode('SNAPSHOT_UNAVAILABLE'); return this.result([DurableStateStore.safeReason(error)]); }
      if (!runnerConditionsValid(policy, snapshot, proposal)) {
        const audit = this.emit('runner_conditions_rejected', 'rejected', ['RUNNER_CONDITIONS_INVALID'], 'nexus', null, null);
        return this.result(['RUNNER_CONDITIONS_INVALID'], audit);
      }
    }
    if (proposal.stop_price === null) {
      if (proposal.target_state === null || proposal.target_state === r.state) return this.result([], null, true);
      const check = validateProtectionChange(this.validatorInput(
        { client_order_id: this.clientId(`noop|${proposal.proposal_id}`), symbol: policy.symbol, role: 'stop_loss',
          order_side: policy.side === 'LONG' ? 'SELL' : 'BUY', position_side: policy.position_mode === 'hedge' ? policy.side : null,
          quantity: 1, reduce_only: true, close_position: false, trigger_price: policy.initial_stop_price,
          limit_price: null, working_type: 'MARK_PRICE', activate_price: null, callback_rate: null,
          policy_id: policy.policy_id, policy_version: 1,
          generation: 0, replace_of_order_id: null, created_at: this.iso(), reason: 'state_only' },
        await this.readSnapshot(policy.side), null, 'nexus', proposal.target_state, proposal.provider));
      if (!check.ok) return this.result(check.reasons);
      this.record = { ...this.requireRecord(), state: proposal.target_state };
      this.config.store.save(this.record);
      const audit = this.emit('ai_state_transition', 'accepted', [], 'nexus', proposal.target_state, null);
      return this.result([], audit, true);
    }
    let snapshot: PositionSnapshot;
    try { snapshot = await this.readSnapshot(policy.side); }
    catch (error) { this.enterSafeMode('SNAPSHOT_UNAVAILABLE'); return this.result([DurableStateStore.safeReason(error)]); }
    const stop = bestStop(r.acknowledged, policy.side);
    const previousStop = stop?.trigger_price ?? null;
    const trigger = quantizePrice(proposal.stop_price, this.config.filters);
    const qty = quantizeQuantity(snapshot.quantity, this.config.filters);
    const intent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|ai|${proposal.proposal_id}|${trigger}`),
      policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
      role: proposal.target_state === 'RUNNER_ACTIVE' ? 'runner_stop' : 'stop_loss',
      quantity: qty, trigger_price: trigger, close_position: false, generation: r.desired.length + 1,
      at: this.iso(), reason: `ai_proposal:${proposal.proposal_id}`,
      replace_of_order_id: stop?.order_id ?? null });
    return this.safeReplace({ intent, old: stop, snapshot, previousStop, actor: 'nexus', provider: proposal.provider,
      targetState: proposal.target_state, action: 'apply_ai_stop_proposal' });
  }

  /** Deterministic continuation when AI quota is gone; exchange orders survive. */
  async onMarketTick(snapshot: PositionSnapshot, extremePrice?: number): Promise<ProtectionResult> {
    const policy = this.policy();
    const r = this.requireRecord();
    if (r.kill_switch || r.paused || r.consecutive_failures >= 3 && this.config.now() < r.circuit_open_until_ms) {
      return this.result(['ENGINE_HALTED']);
    }
    const mode = !r.quota_available ? 'fallback'
      : r.state === 'RUNNER_ACTIVE' || r.state === 'RUNNER_ARMING' ? 'trailing' : null;
    if (mode === null) return this.result([], null, true);
    const stop = bestStop(r.acknowledged, policy.side);
    if (!stop) return this.result(['NO_ACKNOWLEDGED_STOP']);
    const extreme = extremePrice ?? snapshot.mark_price;
    const next = deterministicStop(policy, snapshot, stop.trigger_price, extreme, mode, this.config.filters);
    if (next === null) return this.result([], null, true);
    const qty = quantizeQuantity(snapshot.quantity, this.config.filters);
    if (qty <= 0) return this.result(['STOP_QUANTITY_BELOW_STEP']);
    const intent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|${mode}|${r.desired.length + 1}|${next}|${qty}`),
      policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
      role: mode === 'fallback' ? 'stop_loss' : 'trailing_stop',
      quantity: qty, trigger_price: next, close_position: false, generation: r.desired.length + 1,
      at: this.iso(), reason: `${mode}_ratchet`, replace_of_order_id: stop.order_id });
    return this.safeReplace({ intent, old: stop, snapshot, previousStop: stop.trigger_price,
      actor: 'system', targetState: mode === 'fallback' && r.state !== 'FAILSAFE_MANAGEMENT' ? 'FAILSAFE_MANAGEMENT' : null,
      action: `${mode}_ratchet` });
  }

  setQuota(available: boolean, provider: string | null = null): void {
    const r = this.requireRecord();
    if (available && provider !== null && !isApprovedFreeProvider(provider, this.policy())) {
      this.emit('paid_provider_rejected', 'rejected', ['PAID_OR_UNAPPROVED_PROVIDER_BLOCKED'], 'system', null, null);
      return;
    }
    this.record = { ...r, quota_available: available, ai_provider: available ? provider : null,
      paused: available ? true : r.paused };
    this.config.store.save(this.record);
    if (!available) this.enterFailSafe('AI_QUOTA_EXHAUSTED');
    else this.emit('ai_recovered_reconcile_required', 'no_action', ['RECONCILE_REQUIRED_BEFORE_AI_CHANGE'], 'system', null, null);
  }

  enterFailSafe(reason: string): ProtectionResult {
    const r = this.requireRecord();
    if (r.state === 'CLOSED_CONFIRMED' || r.state === 'FAILSAFE_MANAGEMENT') return this.result([]);
    if (!r.policy) return this.result(['NO_EXIT_POLICY']);
    this.record = { ...r, quota_available: false };
    this.config.store.save(this.record);
    const audit = this.emit('failsafe_engaged', 'accepted', [reason], 'system', 'FAILSAFE_MANAGEMENT', null);
    return this.result([reason], audit, true);
  }

  enterSafeMode(reason: string): ProtectionResult {
    const r = this.requireRecord();
    if (r.state === 'SAFE_MODE') return this.result([reason]);
    // No order mutation: stale/unknown exchange state must never trigger a guess.
    this.record = { ...r, state: 'SAFE_MODE' };
    this.config.store.save(this.record);
    const audit = this.emit('safe_mode_entered', 'accepted', [reason], 'watchdog', 'SAFE_MODE', null);
    return this.result([reason], audit, false);
  }

  /** Full exchange reconciliation after restart, timeout, reconnect or AI recovery. */
  async reconcile(): Promise<ProtectionResult> {
    const r = this.requireRecord();
    const policy = r.policy;
    if (!policy) return this.result(['NO_EXIT_POLICY']);
    let snapshot: PositionSnapshot;
    let open: readonly ProtectiveOrderSnapshot[];
    try {
      snapshot = await this.config.adapter.readPosition(policy.symbol, policy.side);
      open = await this.config.adapter.readOpenOrders(policy.symbol);
    } catch (error) {
      return this.enterSafeMode(DurableStateStore.safeReason(error));
    }
    // Kill switch freezes every mutation, including "risk-reducing" cancels.
    if (r.kill_switch) {
      const audit = this.emit('reconcile_blocked_kill_switch', 'rejected', ['KILL_SWITCH_ACTIVE'], 'watchdog', null, null);
      return this.result(['KILL_SWITCH_ACTIVE'], audit, false);
    }
    const reasons: string[] = [];
    let state: ProtectionState = r.state;
    if (snapshot.quantity <= 0) {
      state = 'EXIT_PENDING_RECONCILIATION';
      const remaining: ProtectiveOrderSnapshot[] = [];
      for (const order of open) {
        const ack = await this.config.adapter.cancel(order.order_id, order.client_order_id, policy.symbol);
        if (ack.status === 'accepted') {
          remaining.push({ ...order, status: 'CANCELED' });
        } else { reasons.push(`ORPHAN_CANCEL_FAILED:${order.order_id}`); remaining.push(order); }
      }
      if (remaining.every((o) => o.status === 'CANCELED')) state = 'CLOSED_CONFIRMED';
      this.record = { ...this.requireRecord(), state, acknowledged: remaining, protected_for_quantity: 0,
        paused: false, last_reconcile_at: this.iso(), last_heartbeat_at: this.iso() };
      this.config.store.save(this.record);
      const audit = this.emit('reconcile_flat', 'accepted', reasons, 'watchdog', state, null);
      return this.result(reasons, audit, reasons.length === 0);
    }

    const stops = open.filter((o) => o.role !== 'take_profit');
    const best = bestStop(open, policy.side);
    const acknowledged: ProtectiveOrderSnapshot[] = [...open];
    if (best) {
      for (const duplicate of stops.filter((o) => o.order_id !== best.order_id)) {
        const ack = await this.config.adapter.cancel(duplicate.order_id, duplicate.client_order_id, policy.symbol);
        if (ack.status === 'accepted') {
          const idx = acknowledged.findIndex((o) => o.order_id === duplicate.order_id);
          if (idx >= 0) acknowledged.splice(idx, 1);
        } else reasons.push(`DUPLICATE_CANCEL_FAILED:${duplicate.order_id}`);
      }
    }

    let covering = best && best.quantity >= snapshot.quantity - EPS ? best : null;
    if (!covering) {
      const candidate = best?.trigger_price ?? initialStopForFill(policy, snapshot.entry_price, this.config.filters);
      const qty = quantizeQuantity(snapshot.quantity, this.config.filters);
      const intent = reduceIntent({ client_order_id: this.clientId(`${policy.policy_id}|restore|${r.desired.length + 1}|${qty}|${candidate}`),
        policy_id: policy.policy_id, symbol: policy.symbol, side: policy.side, position_mode: policy.position_mode,
        role: 'stop_loss', quantity: qty, trigger_price: candidate, close_position: false,
        generation: r.desired.length + 1, at: this.iso(), reason: 'reconcile_restore_coverage' });
      const check = validateProtectionChange(this.validatorInput(intent, snapshot, null, 'watchdog', null));
      if (check.ok) {
        const submitted = await this.submitVerified(intent);
        if (submitted.ok && submitted.order) {
          acknowledged.push(submitted.order);
          covering = submitted.order;
        } else reasons.push(...submitted.reasons);
      } else reasons.push(...check.reasons);
    }

    if (covering === null) {
      // NO acknowledged coverage: never report protected and never disarm the watchdog.
      this.record = { ...this.requireRecord(), acknowledged, paused: false,
        last_reconcile_at: this.iso(), last_heartbeat_at: this.iso() };
      this.config.store.save(this.record);
      reasons.push('NO_ACKNOWLEDGED_COVERAGE');
      const audit = this.emit('reconcile_protection_not_restored', 'rejected', reasons, 'watchdog', null, null);
      return this.result(reasons, audit, false);
    }

    const activeState: ProtectionState = r.state === 'SAFE_MODE' || r.state === 'ENTRY_PENDING_PROTECTION'
      ? (r.quota_available ? 'FIXED_PROTECTED' : 'FAILSAFE_MANAGEMENT') : r.state;
    this.record = { ...this.requireRecord(), state: activeState, acknowledged,
      protected_for_quantity: snapshot.quantity, paused: false,
      last_reconcile_at: this.iso(), last_heartbeat_at: this.iso() };
    this.config.store.save(this.record);
    const audit = this.emit('reconcile_complete', reasons.length === 0 ? 'accepted' : 'no_action', reasons,
      'watchdog', activeState, { order_id: covering.order_id, client_order_id: covering.client_order_id,
        classification: 'acknowledged', acknowledged_at: covering.acknowledged_at });
    return this.result(reasons, audit, true);
  }

  killSwitch(active: boolean): void {
    const r = this.requireRecord();
    this.record = { ...r, kill_switch: active };
    this.config.store.save(this.record);
    this.emit(active ? 'kill_switch_on' : 'kill_switch_off', 'accepted', [], 'system', null, null);
  }

  pause(reason: string): void {
    const r = this.requireRecord();
    this.record = { ...r, paused: true };
    this.config.store.save(this.record);
    this.emit('worker_paused', 'no_action', [reason], 'watchdog', null, null);
  }

  resume(): void {
    const r = this.requireRecord();
    this.record = { ...r, paused: false };
    this.config.store.save(this.record);
    this.emit('worker_resumed', 'no_action', [], 'watchdog', null, null);
  }

  heartbeat(): void { this.noteSuccess(); }

  /** Entry gate: fail closed on every unknown/unverified condition. */
  entryGate(): readonly string[] {
    const r = this.record;
    if (!r) return ['ENGINE_NOT_BOOTED'];
    const reasons: string[] = [];
    if (r.kill_switch) reasons.push('KILL_SWITCH_ACTIVE');
    if (r.paused) reasons.push('WORKER_PAUSED');
    if (!r.policy) reasons.push('NO_EXIT_POLICY');
    if (!isProtected(r)) reasons.push('PROTECTION_NOT_VERIFIED');
    if (r.policy?.ai_required_for_entry && !r.quota_available) reasons.push('AI_QUOTA_EXHAUSTED');
    if (r.consecutive_failures >= 3 && this.config.now() < r.circuit_open_until_ms) reasons.push('CIRCUIT_OPEN');
    return reasons;
  }

  canOpenEntry(): boolean {
    return this.entryGate().length === 0;
  }
}
