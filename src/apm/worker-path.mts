/**
 * APM ↔ canonical Divisi 06 worker contract adapter (verification only).
 *
 * Mirrors the claim → start → heartbeat → finish lifecycle and fencing/
 * idempotency semantics of the NEXUS Edge worker (migration 0007) without
 * touching production schema, queues, cron or credentials. It is fail-closed:
 * trading task types are NOT allowlisted by the canonical Stage 0/1 worker,
 * so a caller must explicitly arm an isolated task type; no live scheduler is
 * started and no order is created by this adapter itself.
 */
import type { AutonomousPositionManager } from './manager.mts';
import { DurableStateStore } from '../protection/durable-store.mts';

export type TaskStatus = 'claimed' | 'running' | 'succeeded' | 'queued' | 'dead_letter';

export interface WorkerTask {
  readonly task_id: string;
  readonly task_type: string;
  readonly autonomy_stage: 'observe' | 'propose';
  readonly fencing_token: number;
  readonly lease_owner: string;
  readonly lease_expires_at_ms: number;
  readonly attempt_count: number;
  readonly max_attempts: number;
  readonly status: TaskStatus;
}

export interface WorkerControls {
  readonly worker_enabled: boolean;
  readonly paused: boolean;
  readonly kill_switch: boolean;
  readonly autonomy_stage: 0 | 1;
  readonly daily_budget_usd: number;
  readonly max_concurrency: 1;
}

export interface WorkerAudit {
  readonly action: string;
  readonly task_id: string;
  readonly outcome: 'success' | 'denied' | 'failure';
  readonly detail: string;
}

export interface WorkerRpc {
  controls(): Promise<WorkerControls>;
  claim(worker: string, leaseSeconds: number, nowMs: number): Promise<WorkerTask | null>;
  start(task: WorkerTask, worker: string, token: number, leaseSeconds: number, nowMs: number): Promise<boolean>;
  heartbeat(task: WorkerTask, worker: string, token: number, leaseSeconds: number, nowMs: number): Promise<boolean>;
  finish(task: WorkerTask, worker: string, token: number, success: boolean,
    outputRef: string, error: string | null, nowMs: number): Promise<boolean>;
  /** Durable first-wins effect ledger: a replayed task must not re-run APM. */
  hasEffect(taskId: string, effectKey: string): Promise<boolean>;
  recordEffect(taskId: string, effectKey: string): Promise<boolean>;
  audit(event: WorkerAudit): Promise<void>;
}

export interface TaskRunResult {
  readonly ok: boolean;
  readonly status: 'idle' | 'completed' | 'replayed' | 'retried' | 'dead_letter' | 'denied';
  readonly reasons: readonly string[];
  readonly task_id: string | null;
}

export interface TaskRunnerConfig {
  readonly apm: AutonomousPositionManager;
  readonly rpc: WorkerRpc;
  readonly worker_id?: string;
  readonly lease_seconds?: number;
  readonly now?: () => number;
  /** Empty by default: no trading task is allowed by the canonical worker. */
  readonly allowed_task_types?: readonly string[];
}

export class ApmTaskRunner {
  private readonly config: TaskRunnerConfig;
  private readonly now: () => number;
  private readonly worker: string;
  private readonly leaseSeconds: number;
  private readonly allowed: readonly string[];

  constructor(config: TaskRunnerConfig) {
    const lease = config.lease_seconds ?? 90;
    if (!Number.isInteger(lease) || lease < 30 || lease > 300) throw new Error('LEASE_SECONDS_OUT_OF_RANGE');
    this.config = config;
    this.now = config.now ?? Date.now;
    this.worker = config.worker_id ?? 'apm-task-worker';
    this.leaseSeconds = lease;
    this.allowed = config.allowed_task_types ?? [];
  }

  /** One bounded task per invocation; no internal loop and no scheduler. */
  async runOne(): Promise<TaskRunResult> {
    const at = this.now();
    const controls = await this.config.rpc.controls();
    if (!controls.worker_enabled || controls.paused || controls.kill_switch
      || controls.daily_budget_usd !== 0 || controls.max_concurrency !== 1
      || (controls.autonomy_stage !== 0 && controls.autonomy_stage !== 1)) {
      return this.denied(null, 'RUNTIME_CONTROLS_DENIED');
    }
    const task = await this.config.rpc.claim(this.worker, this.leaseSeconds, at);
    if (!task) return { ok: true, status: 'idle', reasons: [], task_id: null };
    if (!this.allowed.includes(task.task_type)) {
      await this.config.rpc.audit({ action: 'task.finish.denied', task_id: task.task_id,
        outcome: 'denied', detail: `TASK_TYPE_NOT_ALLOWED:${task.task_type}` });
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false,
        '', 'TASK_TYPE_NOT_ALLOWED', at);
      return this.denied(task.task_id, `TASK_TYPE_NOT_ALLOWED:${task.task_type}`);
    }
    const started = await this.config.rpc.start(task, this.worker, task.fencing_token, this.leaseSeconds, at);
    if (!started) return this.denied(task.task_id, 'START_FENCE_INVALID');

    const effectKey = `apm-cycle:${task.task_id}`;
    if (await this.config.rpc.hasEffect(task.task_id, effectKey)) {
      await this.config.rpc.heartbeat(task, this.worker, task.fencing_token, this.leaseSeconds, this.now());
      await this.config.rpc.finish(task, this.worker, task.fencing_token, true, 'replayed-effect', null, this.now());
      return { ok: true, status: 'replayed', reasons: ['TASK_EFFECT_ALREADY_RECORDED'], task_id: task.task_id };
    }

    const alive = await this.config.rpc.heartbeat(task, this.worker, task.fencing_token, this.leaseSeconds, this.now());
    if (!alive) {
      await this.config.rpc.audit({ action: 'task.heartbeat.denied', task_id: task.task_id,
        outcome: 'denied', detail: 'LEASE_OR_FENCE_INVALID' });
      return this.denied(task.task_id, 'LEASE_LOST_BEFORE_EXECUTION');
    }

    let reasons: readonly string[] = [];
    try {
      const report = await this.config.apm.runOnce();
      reasons = report.reasons;
    } catch (error) {
      reasons = [`APM_CYCLE_FAILED:${DurableStateStore.safeReason(error)}`];
    }
    const success = reasons.length === 0;
    // Only a successful cycle commits the effect; a failed attempt may retry.
    if (success) await this.config.rpc.recordEffect(task.task_id, effectKey);
    const outputRef = success ? `apm-cycle:${task.task_id}:ok` : DurableStateStore.safeReason(reasons.join(';'));
    const finalized = await this.config.rpc.finish(task, this.worker, task.fencing_token,
      success, outputRef, success ? null : outputRef, this.now());
    if (!finalized) return this.denied(task.task_id, 'FINISH_FENCE_INVALID');
    const status: TaskRunResult['status'] = success ? 'completed'
      : task.attempt_count >= task.max_attempts ? 'dead_letter' : 'retried';
    return { ok: success, status, reasons, task_id: task.task_id };
  }

  private denied(task_id: string | null, reason: string): TaskRunResult {
    return { ok: false, status: 'denied', reasons: [reason], task_id };
  }
}

const CANONICAL_TASK_TYPES = Object.freeze(['system.healthcheck', 'knowledge.ingest']);

interface StoredTask {
  task_id: string;
  task_type: string;
  autonomy_stage: 'observe' | 'propose';
  fencing_token: number;
  lease_owner: string;
  lease_expires_at_ms: number;
  attempt_count: number;
  max_attempts: number;
  status: TaskStatus;
  available_at_ms: number;
}

export class MemoryWorkerRpc implements WorkerRpc {
  private readonly tasks = new Map<string, StoredTask>();
  private readonly effects = new Set<string>();
  private readonly auditEvents: WorkerAudit[] = [];
  private controlsState: WorkerControls;
  private readonly claimTypes: readonly string[];

  constructor(config: {
    readonly controls?: Partial<WorkerControls>;
    /** Simulates a future BOS-authorized stage; canonical types by default. */
    readonly claimTypes?: readonly string[];
  } = {}) {
    this.controlsState = { worker_enabled: true, paused: false, kill_switch: false,
      autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1, ...config.controls };
    this.claimTypes = config.claimTypes ?? CANONICAL_TASK_TYPES;
  }

  get audits(): readonly WorkerAudit[] { return this.auditEvents; }
  get effectsSeen(): readonly string[] { return [...this.effects]; }

  setControls(patch: Partial<WorkerControls>): void { this.controlsState = { ...this.controlsState, ...patch }; }

  enqueue(task: { task_id: string; task_type: string; autonomy_stage?: 'observe' | 'propose'; max_attempts?: number }): void {
    this.tasks.set(task.task_id, { task_id: task.task_id, task_type: task.task_type,
      autonomy_stage: task.autonomy_stage ?? 'observe', fencing_token: 0, lease_owner: '',
      lease_expires_at_ms: 0, attempt_count: 0, max_attempts: task.max_attempts ?? 3,
      status: 'queued', available_at_ms: 0 });
  }

  getTask(id: string): WorkerTask | undefined {
    const task = this.tasks.get(id);
    return task ? { ...task } : undefined;
  }

  async controls(): Promise<WorkerControls> { return { ...this.controlsState }; }

  async claim(worker: string, leaseSeconds: number, nowMs: number): Promise<WorkerTask | null> {
    const c = this.controlsState;
    if (!c.worker_enabled || c.paused || c.kill_switch || c.daily_budget_usd !== 0
      || c.max_concurrency !== 1 || (c.autonomy_stage !== 0 && c.autonomy_stage !== 1)) return null;
    for (const task of this.tasks.values()) {
      if (task.status !== 'claimed' && task.status !== 'running') continue;
      if (task.lease_expires_at_ms > nowMs) continue;
      const retry = task.attempt_count < task.max_attempts;
      task.status = retry ? 'queued' : 'dead_letter';
      task.lease_owner = '';
      task.lease_expires_at_ms = 0;
      task.available_at_ms = retry ? nowMs + this.backoff(task.attempt_count) : task.available_at_ms;
      await this.audit({ action: 'task.lease_expired', task_id: task.task_id,
        outcome: retry ? 'success' : 'failure', detail: String(task.attempt_count) });
    }
    const active = [...this.tasks.values()].some((t) => (t.status === 'claimed' || t.status === 'running')
      && t.lease_expires_at_ms > nowMs);
    if (active) return null;
    const picked = [...this.tasks.values()].find((t) => t.status === 'queued'
      && t.available_at_ms <= nowMs && t.attempt_count < t.max_attempts
      && this.claimTypes.includes(t.task_type)
      && (c.autonomy_stage === 0 ? t.task_type === 'system.healthcheck' && t.autonomy_stage === 'observe'
        : t.autonomy_stage === 'observe' || t.autonomy_stage === 'propose'));
    if (!picked) return null;
    picked.status = 'claimed';
    picked.lease_owner = worker;
    picked.lease_expires_at_ms = nowMs + Math.min(300, Math.max(30, leaseSeconds)) * 1000;
    picked.fencing_token += 1;
    picked.attempt_count += 1;
    return { ...picked };
  }

  async start(task: WorkerTask, worker: string, token: number, leaseSeconds: number, nowMs: number): Promise<boolean> {
    const current = this.tasks.get(task.task_id);
    if (!current || current.lease_owner !== worker || current.fencing_token !== token
      || current.status !== 'claimed' || current.lease_expires_at_ms <= nowMs) return false;
    current.status = 'running';
    current.lease_expires_at_ms = nowMs + Math.min(300, Math.max(30, leaseSeconds)) * 1000;
    return true;
  }

  async heartbeat(task: WorkerTask, worker: string, token: number, leaseSeconds: number, nowMs: number): Promise<boolean> {
    const current = this.tasks.get(task.task_id);
    if (!current || current.lease_owner !== worker || current.fencing_token !== token
      || current.status !== 'running' || current.lease_expires_at_ms <= nowMs) return false;
    current.lease_expires_at_ms = nowMs + Math.min(300, Math.max(30, leaseSeconds)) * 1000;
    return true;
  }

  async finish(task: WorkerTask, worker: string, token: number, success: boolean,
    outputRef: string, error: string | null, nowMs: number): Promise<boolean> {
    const current = this.tasks.get(task.task_id);
    if (!current || current.lease_owner !== worker || current.fencing_token !== token
      || (current.status !== 'claimed' && current.status !== 'running')
      || current.lease_expires_at_ms <= nowMs) return false;
    current.status = success ? 'succeeded'
      : current.attempt_count < current.max_attempts ? 'queued' : 'dead_letter';
    current.available_at_ms = !success && current.status === 'queued'
      ? nowMs + this.backoff(current.attempt_count) : current.available_at_ms;
    current.lease_owner = '';
    current.lease_expires_at_ms = 0;
    await this.audit({ action: success ? 'task.finish' : 'task.retry', task_id: task.task_id,
      outcome: success ? 'success' : current.status === 'dead_letter' ? 'failure' : 'success',
      detail: success ? outputRef : error ?? 'worker failed' });
    return true;
  }

  async hasEffect(taskId: string, effectKey: string): Promise<boolean> {
    return this.effects.has(`${taskId}|${effectKey}`);
  }

  async recordEffect(taskId: string, effectKey: string): Promise<boolean> {
    const key = `${taskId}|${effectKey}`;
    if (this.effects.has(key)) return false;
    this.effects.add(key);
    return true;
  }

  async audit(event: WorkerAudit): Promise<void> { this.auditEvents.push(event); }

  private backoff(attempt: number): number {
    return Math.min(900, 15 * 2 ** Math.min(Math.max(attempt - 1, 0), 6)) * 1000;
  }
}
