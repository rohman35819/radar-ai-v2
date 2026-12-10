/**
 * Leased protection worker (Divisi 06).
 *
 * Wraps the non-LLM Watchdog with an atomic SQL lease and fencing token. Only
 * the worker that holds the current token may tick or write state; a takeover
 * invalidates the old token immediately. Every tick is flushed before it is
 * reported, and failed flushes are dead-lettered instead of being retried with
 * stale state. No scheduler, cron, network side effect or production schema
 * change is performed here: the runtime must call start()/run() explicitly.
 */
import type { AuditEvent, ExitPolicyV1, ProtectionRecord, SymbolFilters } from './contracts.mts';
import { DurableStateStore } from './durable-store.mts';
import type { StorageAdapter } from './durable-store.mts';
import type { ExchangeAdapter } from './exchange-adapter.mts';
import { ProtectionEngine } from './protection-engine.mts';
import type { ProtectionResult } from './protection-engine.mts';
import { Watchdog } from './watchdog.mts';
import type { WatchdogStatus } from './watchdog.mts';
import type { LeaseGrant } from './sql-protection-store.mts';

export interface LeaseCapableStore extends StorageAdapter {
  load(key: string): Promise<ProtectionRecord | null>;
  /** Optional atomic bootstrap for stores whose lease rows require a checkpoint first. */
  initialize?(key: string, record: ProtectionRecord): Promise<boolean>;
  claim(key: string, worker: string, leaseSeconds: number, nowMs: number): Promise<LeaseGrant | null>;
  heartbeat(key: string, worker: string, token: number, leaseSeconds: number): Promise<boolean>;
  release(key: string, worker: string, token: number): Promise<boolean>;
  flush(): Promise<void>;
  deadLetter(key: string, code: string, summary: string, state: string | null): Promise<boolean>;
  appendAudit(key: string, event: AuditEvent): Promise<boolean>;
  readonly pending_writes: number;
}

export interface LeasedWorkerConfig {
  readonly store: LeaseCapableStore;
  readonly adapter: ExchangeAdapter;
  readonly filters: SymbolFilters;
  readonly policy: ExitPolicyV1 | null;
  readonly key: string;
  readonly worker_id: string;
  readonly lease_seconds?: number;
  readonly interval_ms?: number;
  readonly max_failures?: number;
  readonly backoff_ms?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface LeasedWorkerStatus extends WatchdogStatus {
  readonly leased: boolean;
  readonly fencing_token: number | null;
  readonly lease_expires_at_ms: number | null;
  readonly pending_writes: number;
  readonly failures: number;
  readonly last_error: string | null;
}

export class LeasedProtectionWorker {
  private readonly config: LeasedWorkerConfig;
  private readonly store: DurableStateStore;
  private readonly engine: ProtectionEngine;
  private readonly watchdog: Watchdog;
  private readonly leaseSeconds: number;
  private readonly now: () => number;
  private grant: LeaseGrant | null = null;
  private running = false;
  private stopped = false;
  private failures = 0;
  private lastError: string | null = null;

  constructor(config: LeasedWorkerConfig) {
    this.config = config;
    const lease = config.lease_seconds ?? 60;
    if (!Number.isInteger(lease) || lease < 15 || lease > 300) {
      throw new Error('LEASE_SECONDS_OUT_OF_RANGE');
    }
    this.leaseSeconds = lease;
    this.now = config.now ?? Date.now;
    this.store = new DurableStateStore(config.store);
    this.engine = new ProtectionEngine({ adapter: config.adapter, store: this.store,
      filters: config.filters, now: this.now });
    this.watchdog = new Watchdog({ engine: this.engine, adapter: config.adapter,
      policy: config.policy, key: config.key, now: this.now,
      interval_ms: config.interval_ms ?? 1000,
      max_failures: config.max_failures ?? 3,
      backoff_ms: config.backoff_ms ?? 2000,
      ...(config.sleep ? { sleep: config.sleep } : {}) });
  }

  /** Claim the position lease and load authoritative state before any tick. */
  async start(): Promise<LeaseGrant> {
    if (this.running) throw new Error('WORKER_ALREADY_RUNNING');
    const loaded = await this.config.store.load(this.config.key);
    if (loaded === null && this.config.store.initialize && this.config.policy) {
      // SQL lease rows require a checkpoint before claim_position can succeed.
      const initial = this.engine.boot(this.config.policy);
      const initialized = await this.config.store.initialize(this.config.key, initial);
      if (!initialized) {
        const raced = await this.config.store.load(this.config.key);
        if (!raced) throw new Error('PERSISTENCE_INITIALIZE_CONFLICT');
        this.engine.restore(this.config.key);
      }
    }
    const grant = await this.config.store.claim(this.config.key, this.config.worker_id,
      this.leaseSeconds, this.now());
    if (!grant) throw new Error('LEASE_CLAIM_FAILED');
    this.grant = grant;
    this.failures = 0;
    this.lastError = null;
    this.stopped = false;
    this.watchdog.start();
    this.running = true;
    return grant;
  }

  /** One deterministic, fenced tick. Never writes after losing the lease. */
  async tickOnce(): Promise<ProtectionResult> {
    if (!this.running || this.stopped) return this.idle('WORKER_STOPPED');
    const grant = this.grant;
    if (!grant) return this.idle('NO_LEASE');
    const held = await this.config.store.heartbeat(this.config.key, this.config.worker_id,
      grant.token, this.leaseSeconds);
    if (!held) {
      await this.halt('LEASE_LOST');
      return this.idle('LEASE_LOST');
    }
    try {
      const result = await this.watchdog.tickOnce();
      await this.config.store.flush();
      if (!result.ok) {
        this.failures += 1;
        this.lastError = DurableStateStore.safeReason(result.reasons.join(';'));
        if (this.failures >= (this.config.max_failures ?? 3)) {
          await this.deadLetter('CIRCUIT_OPEN', result.reasons);
          await this.halt('CIRCUIT_OPEN');
        }
      } else {
        this.failures = 0;
        this.lastError = null;
      }
      return result;
    } catch (error) {
      this.failures += 1;
      this.lastError = DurableStateStore.safeReason(error);
      await this.deadLetter('TICK_FAILED', [this.lastError]);
      await this.halt('TICK_FAILED');
      return this.idle('TICK_FAILED');
    }
  }

  /** Bounded loop controlled by stop()/kill(); used only by an explicit runtime. */
  async run(): Promise<void> {
    await this.start();
    while (this.running && !this.stopped) {
      await this.tickOnce();
      if (this.config.sleep) await this.config.sleep(this.config.interval_ms ?? 1000);
      else await new Promise<void>((resolve) => setTimeout(resolve, this.config.interval_ms ?? 1000));
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    this.stopped = true;
    this.watchdog.stop();
    await this.config.store.flush();
    await this.releaseLease();
  }

  async kill(reason = 'kill switch'): Promise<void> {
    this.watchdog.kill(reason);
    this.running = false;
    this.stopped = true;
    await this.config.store.flush();
    await this.releaseLease();
  }

  status(): LeasedWorkerStatus {
    const watchdog = this.watchdog.status();
    return { ...watchdog, leased: this.running && this.grant !== null,
      fencing_token: this.grant?.token ?? null,
      lease_expires_at_ms: this.grant?.expires_at_ms ?? null,
      pending_writes: this.config.store.pending_writes,
      failures: this.failures, last_error: this.lastError };
  }

  getState(): ProtectionRecord | null { return this.engine.getState(); }

  private async releaseLease(): Promise<void> {
    if (!this.grant) return;
    try { await this.config.store.release(this.config.key, this.config.worker_id, this.grant.token); }
    catch { /* release failure is recorded by the store/RPC; never fabricate success */ }
    this.grant = null;
  }

  private async deadLetter(code: string, reasons: readonly string[]): Promise<void> {
    const state = this.engine.getState();
    try {
      await this.config.store.deadLetter(this.config.key, code,
        DurableStateStore.safeReason(reasons.join(';')), state ? JSON.stringify(state) : null);
    } catch { /* dead-letter failure must not clear the circuit */ }
  }

  private async halt(reason: string): Promise<void> {
    this.running = false;
    this.watchdog.kill(reason);
    try { await this.config.store.flush(); } catch { /* already dead-lettered above */ }
    await this.releaseLease();
  }

  private idle(reason: string): ProtectionResult {
    const state = this.engine.getState();
    return { ok: false, state: state?.state ?? 'SAFE_MODE', protected: false,
      protected_quantity: state?.protected_for_quantity ?? 0, reasons: [reason],
      acknowledged: state?.acknowledged ?? [], audit: null };
  }
}
