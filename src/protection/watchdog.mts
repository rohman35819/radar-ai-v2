/**
 * Independent non-LLM watchdog (Divisi 06).
 *
 * No browser, NEXUS chat, AI provider or in-memory timer is needed for an
 * exchange-hosted stop to protect a position. This worker only reconciles and
 * advances deterministic policy while it is running. Sleep is injected so
 * restart/crash drills are deterministic in tests.
 */
import type { ExitPolicyV1, ProtectionState } from './contracts.mts';
import { positionKey } from './contracts.mts';
import type { ExchangeAdapter } from './exchange-adapter.mts';
import { ProtectionEngine } from './protection-engine.mts';
import type { ProtectionResult } from './protection-engine.mts';

export interface WatchdogConfig {
  readonly engine: ProtectionEngine;
  readonly adapter: ExchangeAdapter;
  readonly policy: ExitPolicyV1 | null;
  readonly key: string;
  readonly now: () => number;
  readonly interval_ms?: number;
  readonly max_failures?: number;
  readonly backoff_ms?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface WatchdogStatus {
  readonly running: boolean;
  readonly paused: boolean;
  readonly killed: boolean;
  readonly failures: number;
  readonly needs_reconcile: boolean;
  readonly last_tick_state: ProtectionState | null;
  readonly last_error: string | null;
}

export class Watchdog {
  private running = false;
  private killed = false;
  private failures = 0;
  private needsReconcile = true;
  private stopped = false;
  private lastState: ProtectionState | null = null;
  private lastError: string | null = null;
  private readonly intervalMs: number;
  private readonly maxFailures: number;
  private readonly backoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly config: WatchdogConfig;

  constructor(config: WatchdogConfig) {
    this.config = config;
    this.intervalMs = config.interval_ms ?? 1000;
    this.maxFailures = config.max_failures ?? 3;
    this.backoffMs = config.backoff_ms ?? 2000;
    this.sleep = config.sleep ?? (async (ms) => { await new Promise<void>((resolve) => setTimeout(resolve, ms)); });
  }

  status(): WatchdogStatus {
    const state = this.config.engine.getState();
    return { running: this.running, paused: this.killed || state?.paused === true, killed: this.killed,
      failures: this.failures, needs_reconcile: this.needsReconcile,
      last_tick_state: this.lastState, last_error: this.lastError };
  }

  /** On every start/restart, reconcile with the exchange before any amendment. */
  start(): void {
    if (this.config.policy) this.config.engine.boot(this.config.policy);
    else this.config.engine.restore(this.config.key);
    this.needsReconcile = true;
    this.running = true;
    this.stopped = false;
  }

  stop(): void { this.stopped = true; this.running = false; }

  kill(reason = 'kill switch'): void {
    this.killed = true;
    this.running = false;
    this.stopped = true;
    this.config.engine.killSwitch(true);
    this.config.engine.pause(reason);
  }

  resume(): void {
    this.killed = false;
    this.stopped = false;
    this.running = true;
    this.failures = 0;
    this.needsReconcile = true;
    this.config.engine.killSwitch(false);
    this.config.engine.resume();
  }

  /** One deterministic tick. Failures never delete or cancel existing protection. */
  async tickOnce(): Promise<ProtectionResult> {
    if (this.killed || this.stopped) return this.idle('WORKER_STOPPED');
    const state = this.config.engine.getState();
    if (!state) return this.idle('ENGINE_NOT_BOOTED');
    if (state.paused || state.kill_switch) return this.idle('ENGINE_PAUSED');

    const policy = state.policy;
    if (!policy) return this.idle('NO_EXIT_POLICY');
    try {
      let result: ProtectionResult;
      if (this.needsReconcile) {
        result = await this.config.engine.reconcile();
      } else {
        const snapshot = await this.config.adapter.readPosition(policy.symbol, policy.side);
        result = await this.config.engine.onMarketTick(snapshot);
      }
      if (!result.ok) {
        this.failures += 1;
        this.lastError = result.reasons.join(';');
        this.needsReconcile = true;
        if (this.failures >= this.maxFailures) {
          this.config.engine.pause(`circuit open after ${this.failures} failed ticks`);
          this.running = false;
        }
        this.lastState = result.state;
        return result;
      }
      this.failures = 0;
      this.lastError = null;
      this.needsReconcile = false;
      this.lastState = result.state;
      this.config.engine.heartbeat();
      return result;
    } catch (error) {
      this.failures += 1;
      this.lastError = error instanceof Error ? error.message : String(error);
      this.needsReconcile = true;
      if (this.failures >= this.maxFailures) {
        this.config.engine.pause(`circuit open after ${this.failures} failures`);
        this.running = false;
      }
      return this.idle(`TICK_FAILED:${this.lastError}`);
    }
  }

  /** Bounded loop; call stop() to exit. Sleep is injectable for offline tests. */
  async run(): Promise<void> {
    this.start();
    while (!this.stopped && !this.killed) {
      await this.tickOnce();
      // Always sleep, including after a circuit-open failure: no CPU spin and
      // no recovery until an explicit resume()/restart clears the circuit.
      await this.sleep(this.intervalMs);
      if (!this.running) break;
    }
  }

  markReconnect(): void { this.needsReconcile = true; }

  private idle(reason: string): ProtectionResult {
    const state = this.config.engine.getState();
    return { ok: false, state: state?.state ?? 'SAFE_MODE', protected: false,
      protected_quantity: state?.protected_for_quantity ?? 0, reasons: [reason],
      acknowledged: state?.acknowledged ?? [], audit: null };
  }
}

/** Convenience key builder matching the durable-store key convention. */
export function watchdogKey(symbol: string, side: 'LONG' | 'SHORT', mode: 'one-way' | 'hedge'): string {
  return positionKey(symbol, side, mode);
}
