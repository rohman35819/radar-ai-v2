/**
 * Secure Termux ↔ OpenCode GitHub task relay (Divisi 06, Stage 2 isolated only).
 *
 * Reuses the canonical Agent Platform worker contract (`WorkerRpc`) and the
 * fail-closed admission policy (`evaluateTaskAdmission`). GitHub issues are a
 * task DESCRIPTOR source, not a second execution queue: leases, fencing,
 * first-wins effects and audit remain in the existing worker runtime.
 * No token handling, shell execution, merge, deploy, secret access, order or
 * withdrawal path exists in this module.
 */
import type { WorkerRpc, WorkerTask } from '../apm/worker-path.mts';
import { evaluateTaskAdmission } from '../platform/task-policy.mts';
import { parseTaskIssue, TaskContractError, type RelayIssue, type RelayTask, type RelayTaskType } from './task-contract.mts';

export interface RelayWorkflowResult {
  readonly summary: string;
  readonly changed_files: readonly string[];
  readonly test_results: readonly string[];
  readonly commit_sha: string | null;
  readonly pr_url: string | null;
  readonly blockers: readonly string[];
}

export interface RelayReport extends RelayWorkflowResult {
  readonly status: 'succeeded' | 'rejected' | 'failed';
  readonly task_id: string;
  readonly task_type: RelayTaskType;
  readonly provenance_ref: string;
  readonly started_at: string;
  readonly finished_at: string;
  readonly no_order_submitted: true;
  readonly no_production_mutation: true;
  readonly report_id: string;
}

export interface RelayRunResult {
  readonly status: 'idle' | 'completed' | 'replayed' | 'denied' | 'failed' | 'kill_switch' | 'rejected';
  readonly reasons: readonly string[];
  readonly task_id: string | null;
  readonly report: RelayReport | null;
}

export interface GitHubTaskRelayConfig {
  readonly source: () => Promise<readonly unknown[]>;
  readonly rpc: WorkerRpc;
  readonly workflows: Readonly<Partial<Record<RelayTaskType, (task: RelayTask) => Promise<RelayWorkflowResult>>>>;
  readonly ownerLogin: string;
  readonly workerId?: string;
  readonly leaseSeconds?: number;
  readonly now?: () => number;
  readonly isKilled?: () => boolean;
}

const SECRET = /sk-[A-Za-z0-9_-]{16,}|sb_secret_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:api[_-]?key|secret|password|token)\s*[:=]\s*["']?[A-Za-z0-9/+=._-]{12,}/i;

function clean(value: string | null | undefined, max = 500): string | null {
  if (typeof value !== 'string' || value.length > max) return null;
  return SECRET.test(value) ? '[REDACTED]' : value.trim();
}

function cleanList(values: readonly unknown[] | undefined, max: number): readonly string[] {
  if (!Array.isArray(values) || values.length > max) return [];
  return values.map((value) => clean(typeof value === 'string' ? value : '', 300)).filter((value): value is string => Boolean(value));
}

function buildReport(task: RelayTask, result: RelayWorkflowResult, startedMs: number, nowMs: number): RelayReport {
  const commit = clean(result.commit_sha, 40);
  const pr = clean(result.pr_url, 300);
  return {
    status: 'succeeded', task_id: task.task_id, task_type: task.task_type,
    provenance_ref: task.provenance_ref,
    summary: clean(result.summary, 500) || 'NO_SUMMARY',
    changed_files: cleanList(result.changed_files, 50).filter((path) => !path.includes('..') && !path.startsWith('/')),
    test_results: cleanList(result.test_results, 50),
    commit_sha: commit && /^[0-9a-f]{7,40}$/i.test(commit) ? commit : null,
    pr_url: pr && pr.startsWith('https://github.com/rohman35819/radar-ai-v2/pull/') ? pr : null,
    blockers: cleanList(result.blockers, 20),
    started_at: new Date(startedMs).toISOString(),
    finished_at: new Date(nowMs).toISOString(),
    no_order_submitted: true, no_production_mutation: true,
    report_id: `${task.task_id}:relay-report`,
  };
}

export class GitHubTaskRelay {
  private readonly config: GitHubTaskRelayConfig;
  private readonly now: () => number;
  private readonly worker: string;
  private readonly leaseSeconds: number;
  private stopped = false;

  constructor(config: GitHubTaskRelayConfig) {
    if (!config || typeof config.source !== 'function' || !config.rpc || !config.workflows
      || typeof config.ownerLogin !== 'string' || !config.ownerLogin) throw new Error('RELAY_INVALID_CONFIG');
    const lease = config.leaseSeconds ?? 90;
    if (!Number.isInteger(lease) || lease < 30 || lease > 300) throw new Error('RELAY_INVALID_LEASE');
    this.config = config;
    this.now = config.now ?? Date.now;
    this.worker = config.workerId ?? 'termux-oc-relay';
    this.leaseSeconds = lease;
  }

  shutdown(): void { this.stopped = true; }

  private async audit(taskId: string, action: string, outcome: 'success' | 'denied' | 'failure', detail: string): Promise<void> {
    await this.config.rpc.audit({ action, task_id: taskId, outcome, detail: clean(detail, 512) || '' });
  }

  private result(status: RelayRunResult['status'], reasons: readonly string[], taskId: string | null = null, report: RelayReport | null = null): RelayRunResult {
    return { status, reasons, task_id: taskId, report };
  }

  public async poll(): Promise<RelayRunResult> {
    const nowMs = this.now();
    if (this.stopped || (this.config.isKilled && this.config.isKilled())) {
      return this.result('kill_switch', ['KILL_SWITCH_ON']);
    }
    const controls = await this.config.rpc.controls();
    const admission = evaluateTaskAdmission({
      enabled: controls.worker_enabled,
      control: {
        paused: controls.paused, kill_switch: controls.kill_switch,
        max_concurrency: controls.max_concurrency, daily_budget_usd: controls.daily_budget_usd,
      },
      active_tasks: 0, autonomy_stage: controls.autonomy_stage,
    });
    if (!admission.allow) return this.result('denied', admission.reasons);

    const issues = await this.config.source();
    if (!Array.isArray(issues) || issues.length > 20) return this.result('rejected', ['SOURCE_BOUNDED_INPUT']);
    let task: RelayTask | null = null;
    for (const candidate of issues) {
      try {
        const parsed = parseTaskIssue(candidate as RelayIssue, this.config.ownerLogin, nowMs);
        task = parsed;
        break;
      } catch (error) {
        const code = error instanceof TaskContractError ? error.code : 'TASK_PARSE_ERROR';
        await this.audit('no-task', 'relay.task_rejected', 'denied', code);
      }
    }
    if (!task) return this.result('rejected', ['NO_AUTHORIZED_TASK']);
    const descriptor = task;

    if (await this.config.rpc.hasEffect(descriptor.task_id, 'relay.report')) {
      await this.audit(descriptor.task_id, 'relay.replayed', 'success', 'effect already recorded');
      return this.result('replayed', [], descriptor.task_id, null);
    }
    const claimed: WorkerTask | null = await this.config.rpc.claim(this.worker, this.leaseSeconds, nowMs);
    if (!claimed) return this.result('idle', []);
    if (claimed.task_id !== descriptor.task_id) {
      await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, false, 'TASK_ID_MISMATCH', null, nowMs);
      await this.audit(descriptor.task_id, 'relay.task_mismatch', 'denied', 'TASK_ID_MISMATCH');
      return this.result('denied', ['TASK_ID_MISMATCH'], descriptor.task_id);
    }
    if (!Number.isFinite(claimed.lease_expires_at_ms) || nowMs >= claimed.lease_expires_at_ms) {
      await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, false, 'LEASE_EXPIRED', null, nowMs);
      return this.result('denied', ['LEASE_EXPIRED'], descriptor.task_id);
    }
    if (!await this.config.rpc.start(claimed, this.worker, claimed.fencing_token, this.leaseSeconds, nowMs)) {
      return this.result('denied', ['LEASE_FENCING_REJECTED'], descriptor.task_id);
    }
    if (!await this.config.rpc.heartbeat(claimed, this.worker, claimed.fencing_token, this.leaseSeconds, nowMs)) {
      await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, false, 'HEARTBEAT_REJECTED', null, nowMs);
      return this.result('denied', ['HEARTBEAT_REJECTED'], descriptor.task_id);
    }
    const workflow = this.config.workflows[descriptor.task_type];
    if (!workflow) {
      await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, false, 'WORKFLOW_NOT_ALLOWED', null, nowMs);
      await this.audit(descriptor.task_id, 'relay.workflow_denied', 'denied', 'WORKFLOW_NOT_ALLOWED');
      return this.result('denied', ['WORKFLOW_NOT_ALLOWED'], descriptor.task_id);
    }
    try {
      const outcome = await Promise.race([
        workflow(descriptor),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('TASK_TIMEOUT')), descriptor.timeout_ms)),
      ]);
      const recorded = await this.config.rpc.recordEffect(descriptor.task_id, 'relay.report');
      if (!recorded) {
        await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, true, 'relay:duplicate', null, nowMs);
        return this.result('replayed', [], descriptor.task_id, null);
      }
      const report = buildReport(descriptor, outcome, nowMs, this.now());
      await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, true, report.report_id, null, this.now());
      await this.audit(descriptor.task_id, 'relay.report_written', 'success', report.report_id);
      return this.result('completed', [], descriptor.task_id, report);
    } catch (error) {
      const reason = error instanceof Error && error.message === 'TASK_TIMEOUT' ? 'TASK_TIMEOUT' : 'WORKFLOW_FAILED';
      await this.config.rpc.finish(claimed, this.worker, claimed.fencing_token, false, reason, null, this.now());
      await this.audit(descriptor.task_id, 'relay.workflow_failed', 'failure', reason);
      return this.result('failed', [reason], descriptor.task_id);
    }
  }
}
