/**
 * Canonical worker → paper cycle runner (Divisi 03/05/06/07).
 * One bounded paper-only task. No exchange client or live order path.
 */
import type { WorkerAudit, WorkerRpc } from '../apm/worker-path.mts';
import { evaluateTaskAdmission } from '../platform/task-policy.mts';
import { evaluatePaperRisk } from '../quant/risk.mts';
import type { PaperState } from '../quant/quantFeeder.ts';
import type { PaperDurableStore, PaperIntent, PaperFill } from './durable-store.mts';

export const PAPER_TASK_TYPE = 'paper.cycle';

export interface PaperCycleSignal {
  readonly task_id: string;
  readonly symbol: string;
  readonly direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  readonly compositeAlphaScore: number;
  readonly reference_price: number;
  readonly as_of: string;
  readonly source_task_id: string;
  readonly provenance_ref: string;
  readonly valid: boolean;
}

export interface PaperCycleRequest {
  readonly signal: PaperCycleSignal;
  readonly nowMs: number;
  /** Maximum fraction of account equity allocated as isolated margin, not notional. */
  readonly max_exposure: number;
  readonly requested_margin_fraction: number;
  readonly fee_bps: number;
  readonly slippage_bps: number;
}

export interface PaperCycleExecution {
  readonly state: PaperState;
  /** Actual ENTRY/EXIT events emitted by PaperExecutionEngine. */
  readonly fills: readonly PaperFill[];
}

export type PaperCycleExecutor = (request: PaperCycleRequest) => Promise<PaperState | PaperCycleExecution>;

export interface PaperTaskRunResult {
  readonly status: 'idle' | 'completed' | 'replayed' | 'retried' | 'dead_letter' | 'denied' | 'failure';
  readonly reasons: readonly string[];
  readonly task_id: string | null;
  readonly revision: number | null;
}

export interface PaperTaskRunnerConfig {
  readonly rpc: WorkerRpc;
  readonly store: PaperDurableStore;
  readonly executor: PaperCycleExecutor;
  /** Isolated-margin fraction cap; default 10%. Not a score threshold or leveraged notional. */
  readonly max_exposure?: number;
  /** Expected requested margin fraction for the pre-execution gate; default 3%. */
  readonly requested_margin_fraction?: number;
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
    && typeof s.source_task_id === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s.source_task_id)
    && typeof s.provenance_ref === 'string' && s.provenance_ref === s.source_task_id
    && typeof s.valid === 'boolean';
}

function executionParts(value: PaperState | PaperCycleExecution): PaperCycleExecution {
  if (value && typeof value === 'object' && 'state' in value && 'fills' in value) {
    return value as PaperCycleExecution;
  }
  return { state: value as PaperState, fills: [] };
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
    const requestedMargin = config.requested_margin_fraction ?? 0.03;
    const maxAge = config.max_age_ms ?? 90_000;
    if (!Number.isFinite(maxExposure) || maxExposure <= 0 || maxExposure > 1) throw new Error('PAPER_RUNNER_INVALID_EXPOSURE');
    if (!Number.isFinite(requestedMargin) || requestedMargin < 0 || requestedMargin > maxExposure) throw new Error('PAPER_RUNNER_INVALID_MARGIN_FRACTION');
    if (!Number.isFinite(maxAge) || maxAge <= 0) throw new Error('PAPER_RUNNER_INVALID_MAX_AGE');
    const lease = config.lease_seconds ?? 90;
    if (!Number.isInteger(lease) || lease < 30 || lease > 300) throw new Error('PAPER_RUNNER_INVALID_LEASE');
    const feeBps = config.fee_bps ?? 4;
    const slippageBps = config.slippage_bps ?? 1;
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > 100
      || !Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps > 100) throw new Error('PAPER_RUNNER_INVALID_COST');
    this.config = { ...config, max_exposure: maxExposure, requested_margin_fraction: requestedMargin,
      max_age_ms: maxAge, fee_bps: feeBps, slippage_bps: slippageBps };
    this.now = config.now ?? Date.now;
    this.worker = config.worker_id ?? 'paper-cycle-worker';
    this.leaseSeconds = lease;
    this.allowed = config.allowed_task_types ?? [PAPER_TASK_TYPE];
  }

  private async audit(taskId: string, action: string, outcome: WorkerAudit['outcome'], detail: string): Promise<void> {
    await this.config.rpc.audit({ action, task_id: taskId, outcome, detail: detail.slice(0, 512) });
    await this.config.store.appendAudit({
      id: `${taskId}:${action}`.slice(0, 96),
      timestamp: new Date(this.now()).toISOString(),
      event: action.slice(0, 64), actor: this.worker.slice(0, 96), detail: detail.slice(0, 512),
    });
  }

  private async deny(taskId: string, action: string, reasons: readonly string[]): Promise<PaperTaskRunResult> {
    await this.audit(taskId || 'no-task', action, 'denied', reasons.join(','));
    return { status: 'denied', reasons, task_id: taskId || null, revision: null };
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
      if (existing.status === 'rejected') {
        await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'PRIOR_RISK_DENIAL', null, nowMs);
        await this.audit(taskId, 'paper.replay_rejected', 'denied', existing.idempotency_key);
        return { status: 'denied', reasons: ['PRIOR_RISK_DENIAL'], task_id: taskId, revision: null };
      }
      const [fills, saved] = await Promise.all([this.config.store.listFills(), this.config.store.load()]);
      const committedFill = fills.find((fill) => fill.intent_id === taskId);
      if (!committedFill || !saved) {
        await this.config.rpc.finish(task, this.worker, task.fencing_token, false, 'PAPER_PARTIAL_COMMIT_REQUIRES_RECONCILIATION', null, nowMs);
        await this.audit(taskId, 'paper.partial_commit_detected', 'failure', 'intent exists without complete fill and state');
        return { status: 'failure', reasons: ['PAPER_PARTIAL_COMMIT_REQUIRES_RECONCILIATION'], task_id: taskId, revision: null };
      }
      await this.config.rpc.finish(task, this.worker, task.fencing_token, true, existing.intent_id, null, nowMs);
      await this.audit(taskId, 'paper.replayed', 'success', existing.idempotency_key);
      return { status: 'replayed', reasons: [], task_id: taskId, revision: saved.revision };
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
    // Alpha score is a signal-quality metric, never an order quantity or margin fraction.
    const requestedMargin = signal.direction === 'NEUTRAL' ? 0 : (this.config.requested_margin_fraction ?? 0.03);
    const decision = evaluatePaperRisk({
      kill_switch: controls.kill_switch || durable.kill_switch,
      stale, signal_valid: signal.valid,
      max_exposure: this.config.max_exposure ?? 0.1,
      requested_exposure: requestedMargin,
    });
    if (!decision.allow) {
      const rejected: PaperIntent = {
        idempotency_key: idempotencyKey, intent_id: taskId, symbol: signal.symbol,
        side: signal.direction === 'NEUTRAL' ? 'EXIT' : 'ENTRY',
        reference_price: signal.reference_price, quantity: 1,
        created_at: new Date(nowMs).toISOString(), provenance_ref: signal.provenance_ref, status: 'rejected',
      };
      await this.config.store.recordIntent(rejected);
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, `RISK_DENIED:${decision.reasons.join(',')}`, null, nowMs);
      await this.audit(taskId, 'paper.risk_denied', 'denied', decision.reasons.join(','));
      return { status: 'denied', reasons: decision.reasons, task_id: taskId, revision: null };
    }

    try {
      const raw = await this.config.executor({
        signal, nowMs, max_exposure: this.config.max_exposure ?? 0.1,
        requested_margin_fraction: this.config.requested_margin_fraction ?? 0.03,
        fee_bps: this.config.fee_bps ?? 4, slippage_bps: this.config.slippage_bps ?? 1,
      });
      const result = executionParts(raw);
      const state = result.state;
      if (!state || state.paperOnly !== true || state.liveTrading !== false
        || !Number.isFinite(state.equityUsd) || state.equityUsd <= 0
        || !Array.isArray(result.fills)) throw new Error('PAPER_EXECUTION_RESULT_INVALID');

      for (const fill of result.fills) {
        if (fill.intent_id !== taskId || fill.symbol !== signal.symbol || fill.provenance_ref !== signal.provenance_ref) {
          throw new Error('PAPER_FILL_PROVENANCE_MISMATCH');
        }
      }
      if (result.fills.length > 1) throw new Error('PAPER_CYCLE_MULTIPLE_FILLS_UNSUPPORTED');
      if (result.fills.length === 1) {
        const fill = result.fills[0];
        const intent: PaperIntent = {
          idempotency_key: idempotencyKey, intent_id: taskId, symbol: fill.symbol, side: fill.side,
          reference_price: fill.reference_price, quantity: fill.quantity, created_at: new Date(nowMs).toISOString(),
          provenance_ref: signal.provenance_ref, status: 'recorded',
        };
        await this.config.store.recordIntent(intent);
        await this.config.store.recordFill(fill);
      }
      const revision = await this.config.store.save(state);
      await this.config.rpc.finish(task, this.worker, task.fencing_token, true, `revision:${revision};fills:${result.fills.length}`, null, nowMs);
      await this.audit(taskId, 'paper.cycle_completed', 'success', `revision:${revision};fills:${result.fills.length}`);
      return { status: 'completed', reasons: result.fills.length === 0 ? ['NO_FILL_EVENT'] : [], task_id: taskId, revision };
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 120) : 'UNKNOWN_ERROR';
      await this.config.rpc.finish(task, this.worker, task.fencing_token, false, reason, null, nowMs);
      await this.audit(taskId, 'paper.execution_failed', 'failure', reason);
      return { status: 'failure', reasons: [reason], task_id: taskId, revision: null };
    }
  }
}
