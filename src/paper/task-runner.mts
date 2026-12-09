/**
 * Canonical worker → paper cycle runner (Divisi 03/05/06/07).
 *
 * One bounded task per invocation. Admission, lease/fencing, risk gate and
 * durable effect ledger all fail closed. No exchange client, credential or
 * live order path exists here. Paper state is persisted through the injected
 * PaperDurableStore; a replayed task never executes a second cycle.
 */
import type { WorkerAudit, WorkerRpc } from '../apm/worker-path.mts';
import { evaluateTaskAdmission } from '../platform/task-policy.mts';
import { evaluatePaperRisk } from '../quant/risk.mts';
import type { PaperState } from '../quant/quantFeeder.ts';
import type { PaperDurableStore, PaperFill, PaperIntent } from './durable-store.mts';

export const PAPER_TASK_TYPE = 'paper.cycle';

export interface PaperCycleSignal {
  readonly task_id: string;
  readonly symbol: string;
  readonly direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  readonly compositeAlphaScore: number;
  readonly reference_price: number;
  readonly as_of: string;
  readonly provenance_ref: string;
  readonly valid: boolean;
}

export interface PaperCycleRequest {
  readonly signal: PaperCycleSignal;
  readonly nowMs: number;
  /** Gross notional cap as a fraction of starting paper equity. */
  readonly max_exposure: number;
  readonly fee_bps: number;
  readonly slippage_bps: number;
}

export interface PaperCycleExecution {
  readonly state: PaperState;
  readonly fill: PaperFill;
}

export type PaperCycleExecutor = (request: PaperCycleRequest) => Promise<PaperCycleExecution | null>;

export interface PaperTaskRunResult {
  /** finalize_pending = ledger committed but task finalization must be retried. */
  readonly status: 'idle' | 'completed' | 'no_action' | 'replayed' | 'retried' | 'dead_letter' | 'denied' | 'failure' | 'finalize_pending';
  readonly reasons: readonly string[];
  readonly task_id: string | null;
  readonly revision: number | null;
}

export interface PaperTaskRunnerConfig {
  readonly rpc: WorkerRpc;
  readonly store: PaperDurableStore;
  readonly executor: PaperCycleExecutor;
  readonly max_exposure?: number;
  readonly max_age_ms?: number;
  readonly fee_bps?: number;
  readonly slippage_bps?: number;
  readonly worker_id?: string;
  readonly lease_seconds?: number;
  readonly now?: () => number;
  readonly allowed_task_types?: readonly string[];
}

function isSignal(value: unknown): value is PaperCycleSignal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return typeof s.task_id === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(s.task_id)
    && typeof s.symbol === 'string' && /^[A-Z0-9]{5,20}$/.test(s.symbol)
    && (s.direction === 'LONG' || s.direction === 'SHORT' || s.direction === 'NEUTRAL')
    && typeof s.compositeAlphaScore === 'number' && Number.isFinite(s.compositeAlphaScore)
    && typeof s.reference_price === 'number' && Number.isFinite(s.reference_price) && s.reference_price > 0
    && typeof s.as_of === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(s.as_of) && Number.isFinite(Date.parse(s.as_of))
    && typeof s.provenance_ref === 'string' && s.provenance_ref.length > 0 && s.provenance_ref.length <= 512
    && typeof s.valid === 'boolean';
}

export class PaperTaskRunner {
  private readonly config: PaperTaskRunnerConfig;
  private readonly now: () => number;
  private readonly worker: string;
  private readonly leaseSeconds: number;
  private readonly allowed: readonly string[];

  constructor(config: PaperTaskRunnerConfig) {
    if (!config || !config.rpc || !config.store || typeof config.executor !== 'function') {
      throw new Error('PAPER_RUNNER_INVALID_CONFIG');
    }
    const maxExposure = config.max_exposure ?? 0.1;
    const maxAge = config.max_age_ms ?? 90_000;
    if (!Number.isFinite(maxExposure) || maxExposure <= 0 || maxExposure > 0.1) throw new Error('PAPER_RUNNER_INVALID_EXPOSURE');
    if (!Number.isFinite(maxAge) || maxAge <= 0) throw new Error('PAPER_RUNNER_INVALID_MAX_AGE');
    const lease = config.lease_seconds ?? 90;
    if (!Number.isInteger(lease) || lease < 30 || lease > 300) throw new Error('PAPER_RUNNER_INVALID_LEASE');
    const feeBps = config.fee_bps ?? 4;
    const slippageBps = config.slippage_bps ?? 1;
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > 10
      || !Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps > 10) throw new Error('PAPER_RUNNER_INVALID_COST');
    this.config = { ...config, max_exposure: maxExposure, max_age_ms: maxAge, fee_bps: feeBps, slippage_bps: slippageBps };
    this.now = config.now ?? Date.now;
    this.worker = config.worker_id ?? 'paper-cycle-worker';
    this.leaseSeconds = lease;
    this.allowed = config.allowed_task_types ?? [PAPER_TASK_TYPE];
  }

  private async audit(taskId: string, action: string, outcome: WorkerAudit['outcome'], detail: string): Promise<void> {
    await this.config.rpc.audit({
      action, task_id: taskId, outcome,
      detail: detail.slice(0, 512),
    });
    await this.config.store.appendAudit({
      id: `${taskId}:${action}`.slice(0, 96),
      timestamp: new Date(this.now()).toISOString(),
      event: action.slice(0, 64),
      actor: this.worker.slice(0, 96),
      detail: detail.slice(0, 512),
    });
  }

  private auditDegraded = false;

  /** Audit must never change the outcome of an already-committed cycle. */
  private async auditSafe(taskId: string, action: string, outcome: WorkerAudit['outcome'], detail: string): Promise<void> {
    try { await this.audit(taskId, action, outcome, detail); } catch { this.auditDegraded = true; }
  }

  private auditNotes(): readonly string[] { return this.auditDegraded ? ['AUDIT_DEGRADED'] : []; }

  private async deny(taskId: string, action: string, reasons: readonly string[]): Promise<PaperTaskRunResult> {
    await this.auditSafe(taskId || 'no-task', action, 'denied', reasons.join(','));
    return { status: 'denied', reasons: [...reasons, ...this.auditNotes()], task_id: taskId || null, revision: null };
  }

  public async run(signal: unknown): Promise<PaperTaskRunResult> {
    const nowMs = this.now();
    const controls = await this.config.rpc.controls();
    const durable = await this.config.store.getControl();
    const admission = evaluateTaskAdmission({
      enabled: controls.worker_enabled,
      control: {
        paused: controls.paused || durable.paused,
        kill_switch: controls.kill_switch || durable.kill_switch,
        max_concurrency: controls.max_concurrency,
        daily_budget_usd: controls.daily_budget_usd,
      },
      active_tasks: 0,
      autonomy_stage: controls.autonomy_stage,
    });
    if (!admission.allow) return await this.deny('no-task', 'paper.admission_denied', admission.reasons);

    const task = await this.config.rpc.claim(this.worker, this.leaseSeconds, nowMs);
    if (!task) return { status: 'idle', reasons: [], task_id: null, revision: null };
    const taskId = task.task_id;
    if (!this.allowed.includes(task.task_type)) {
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'TASK_TYPE_NOT_ALLOWED', null, nowMs);
      return await this.deny(taskId, 'paper.task_type_denied', ['TASK_TYPE_NOT_ALLOWED']);
    }
    if (!Number.isFinite(task.lease_expires_at_ms) || nowMs >= task.lease_expires_at_ms) {
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'LEASE_EXPIRED', null, nowMs);
      return await this.deny(taskId, 'paper.lease_expired', ['LEASE_EXPIRED']);
    }

    const idempotencyKey = `${taskId}:paper-cycle`;
    const existing = (await this.config.store.listIntents()).find((row) => row.idempotency_key === idempotencyKey);
    if (existing) {
      const committed = await this.config.store.getCommittedCycle(idempotencyKey);
      const priorState = await this.config.store.load();
      if (existing.status === 'recorded' && committed && priorState
        && priorState.revision >= committed.revision) {
        await this.config.rpc.finish(task, this.worker, task.fencing_token, true, existing.intent_id, null, nowMs);
        await this.audit(taskId, 'paper.replayed', 'success', existing.idempotency_key);
        return { status: 'replayed', reasons: [], task_id: taskId, revision: committed.revision };
      }
      if (existing.status === 'rejected') {
        await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'PRIOR_RISK_DENIAL', null, nowMs);
        return { status: 'denied', reasons: ['PRIOR_RISK_DENIAL'], task_id: taskId, revision: null };
      }
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'PAPER_PARTIAL_COMMIT_DETECTED', null, nowMs);
      return await this.deny(taskId, 'paper.partial_commit_detected', ['PAPER_PARTIAL_COMMIT_DETECTED']);
    }
    if (!isSignal(signal) || signal.task_id !== taskId) {
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'SIGNAL_CONTRACT_INVALID', null, nowMs);
      return await this.deny(taskId, 'paper.signal_invalid', ['SIGNAL_CONTRACT_INVALID']);
    }

    const started = await this.config.rpc.start(task, this.worker, task.fencing_token, this.leaseSeconds, nowMs);
    if (!started) return await this.deny(taskId, 'paper.lease_lost', ['LEASE_FENCING_REJECTED']);
    const beating = await this.config.rpc.heartbeat(task, this.worker, task.fencing_token, this.leaseSeconds, nowMs);
    if (!beating) {
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'HEARTBEAT_REJECTED', null, nowMs);
      return await this.deny(taskId, 'paper.lease_lost', ['HEARTBEAT_REJECTED']);
    }

    const age = nowMs - Date.parse(signal.as_of);
    const stale = !Number.isFinite(age) || age < 0 || age > (this.config.max_age_ms ?? 90_000);
    const maxExposure = this.config.max_exposure ?? 0.1;
    const decision = evaluatePaperRisk({
      kill_switch: controls.kill_switch || durable.kill_switch,
      stale,
      signal_valid: signal.valid,
      max_exposure: maxExposure,
      // Alpha is a confidence score, not a position size. Actual notional is
      // bounded by PaperExecutionEngine and checked again by the atomic ledger.
      requested_exposure: maxExposure,
    });
    if (!decision.allow) {
      const rejected: PaperIntent = {
        idempotency_key: idempotencyKey, intent_id: taskId, symbol: signal.symbol,
        side: signal.direction === 'SHORT' ? 'ENTRY_SHORT' : signal.direction === 'NEUTRAL' ? 'EXIT' : 'ENTRY_LONG',
        reference_price: signal.reference_price, quantity: 0, created_at: new Date(nowMs).toISOString(),
        provenance_ref: signal.provenance_ref, status: 'rejected',
      };
      await this.config.store.recordIntent(rejected);
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, `RISK_DENIED:${decision.reasons.join(',')}`, null, nowMs);
      await this.auditSafe(taskId, 'paper.risk_denied', 'denied', decision.reasons.join(','));
      return { status: 'denied', reasons: [...decision.reasons, ...this.auditNotes()], task_id: taskId, revision: null };
    }

    // Once the ledger commits, finalization is a separate retryable phase.
    // A finish/audit fault must never be reported as an execution failure,
    // otherwise a committed cycle could be finalized as failed.
    let committedRevision: number | null = null;
    try {
      const execution = await this.config.executor({
        signal, nowMs, max_exposure: maxExposure,
        fee_bps: this.config.fee_bps ?? 4, slippage_bps: this.config.slippage_bps ?? 1,
      });
      if (!execution) {
        // A valid signal may produce no transition (position cap/cooldown/filters).
        // Finalize as a no-op; never invent an intent or synthetic fill.
        await this.config.rpc.finish(task, this.worker, task.fencing_token, true, 'paper.no_action', null, nowMs);
        await this.auditSafe(taskId, 'paper.no_action', 'success', 'NO_ENGINE_FILL_EVENT');
        return { status: 'no_action', reasons: ['NO_ENGINE_FILL_EVENT', ...this.auditNotes()], task_id: taskId, revision: null };
      }
      const { state, fill } = execution;
      if (fill.intent_id !== taskId || fill.fill_id !== `${taskId}:paper-fill`
        || fill.symbol !== signal.symbol || fill.reference_price !== signal.reference_price
        || fill.provenance_ref !== signal.provenance_ref || fill.quantity <= 0
        || !Number.isFinite(fill.execution_price) || fill.execution_price <= 0) {
        throw new Error('PAPER_EXECUTION_FILL_CONTRACT_INVALID');
      }
      const intent: PaperIntent = {
        idempotency_key: idempotencyKey, intent_id: taskId, symbol: fill.symbol,
        side: fill.side, reference_price: fill.reference_price, quantity: fill.quantity,
        created_at: new Date(nowMs).toISOString(), provenance_ref: fill.provenance_ref, status: 'recorded',
      };
      const committed = await this.config.store.commitCycle({ intent, fill, state });
      const revision = committed.revision;
      committedRevision = revision;
      const finalized = await this.config.rpc.finish(task, this.worker, task.fencing_token, true, `revision:${revision}`, null, nowMs);
      if (finalized !== true) {
        await this.auditSafe(taskId, 'paper.finalize_pending', 'failure', 'FINALIZE_FENCE_REJECTED');
        return { status: 'finalize_pending', reasons: ['FINALIZE_FENCE_REJECTED', ...this.auditNotes()], task_id: taskId, revision };
      }
      await this.auditSafe(taskId, 'paper.cycle_completed', 'success', `revision:${revision};side=${fill.side};qty=${fill.quantity};fee=${fill.fee_usd};slippage=${fill.slippage_usd}`);
      return { status: 'completed', reasons: [...this.auditNotes()], task_id: taskId, revision };
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 120) : 'UNKNOWN_ERROR';
      if (committedRevision !== null) {
        // Ledger is already durable. Return replayable state instead of double finalizing.
        await this.auditSafe(taskId, 'paper.finalize_pending', 'failure', reason);
        return { status: 'finalize_pending', reasons: [`FINALIZE_PENDING:${reason}`, ...this.auditNotes()], task_id: taskId, revision: committedRevision };
      }
      try {
        await this.config.rpc.finish(task, this.worker, task.fencing_token, false, reason, null, nowMs);
      } catch { /* never mask the original execution failure */ }
      await this.auditSafe(taskId, 'paper.execution_failed', 'failure', reason);
      return { status: 'failure', reasons: [reason, ...this.auditNotes()], task_id: taskId, revision: null };
    }
  }
}
