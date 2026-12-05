/**
 * Canonical NEXUS worker RPC → Agent Platform WorkerRpc adapter.
 *
 * Uses the already deployed lifecycle RPCs from migration 0007; it does not
 * create a second queue or mutate production schema. Controls are injected by
 * a read-only provider and default to fail-closed denial. Effects and audit
 * use the existing durable PaperDurableStore ledger. No secret handling,
 * merge, deploy, order or withdrawal path exists here.
 */
import type { WorkerControls, WorkerRpc, WorkerTask } from '../apm/worker-path.mts';
import type { PaperDurableStore } from './durable-store.mts';

export interface NexusRpcClient {
  rpc(name: string, params: Record<string, unknown>): Promise<{ data?: unknown; error?: unknown }>;
}

export interface NexusRpcConfig {
  readonly client: NexusRpcClient;
  readonly store: PaperDurableStore;
  readonly controlsProvider?: () => Promise<unknown>;
  readonly now?: () => number;
}

const DENIED: WorkerControls = {
  worker_enabled: false, paused: true, kill_switch: true,
  autonomy_stage: 0, daily_budget_usd: 0, max_concurrency: 1,
};

function isControls(value: unknown): value is WorkerControls {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return typeof c.worker_enabled === 'boolean' && typeof c.paused === 'boolean'
    && typeof c.kill_switch === 'boolean' && (c.autonomy_stage === 0 || c.autonomy_stage === 1)
    && c.daily_budget_usd === 0 && c.max_concurrency === 1;
}

function isTask(value: unknown): value is WorkerTask {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const t = value as Record<string, unknown>;
  return typeof t.task_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(t.task_id)
    && typeof t.task_type === 'string' && t.task_type.length > 0 && t.task_type.length <= 64
    && (t.autonomy_stage === 'observe' || t.autonomy_stage === 'propose')
    && Number.isInteger(t.fencing_token) && Number(t.fencing_token) > 0
    && typeof t.lease_owner === 'string' && typeof t.lease_expires_at_ms === 'number'
    && Number.isInteger(t.attempt_count) && Number.isInteger(t.max_attempts)
    && (t.status === 'claimed' || t.status === 'running' || t.status === 'queued'
      || t.status === 'succeeded' || t.status === 'dead_letter');
}

function firstRow(data: unknown): unknown {
  if (Array.isArray(data)) return data[0];
  return data;
}

export function createNexusWorkerRpc(config: NexusRpcConfig): WorkerRpc {
  if (!config || !config.client || typeof config.client.rpc !== 'function' || !config.store) {
    throw new Error('NEXUS_RPC_INVALID_CONFIG');
  }
  const now = config.now ?? Date.now;
  const readControls = async (): Promise<WorkerControls> => {
    if (!config.controlsProvider) return DENIED;
    try {
      const value = await config.controlsProvider();
      return isControls(value) ? value : DENIED;
    } catch { return DENIED; }
  };
  const call = async (name: string, params: Record<string, unknown>, expectBoolean = false): Promise<unknown | boolean> => {
    if (!/^nexus_[a-z_]{3,64}$/.test(name)) throw new Error('NEXUS_RPC_NAME_DENIED');
    let response: { data?: unknown; error?: unknown };
    try { response = await config.client.rpc(name, params); } catch { throw new Error('NEXUS_RPC_UNAVAILABLE'); }
    if (response.error) throw new Error('NEXUS_RPC_ERROR');
    if (expectBoolean) return response.data === true;
    return firstRow(response.data);
  };

  return {
    controls: readControls,
    async claim(worker, leaseSeconds, nowMs) {
      if (typeof worker !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(worker)
        || !Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 300
        || !Number.isFinite(nowMs)) throw new Error('NEXUS_RPC_INVALID_ARGUMENT');
      const row = await call('nexus_claim_task', { p_worker: worker, p_lease_seconds: leaseSeconds });
      if (row === null || row === undefined) return null;
      return isTask(row) ? row : null;
    },
    async start(task, worker, token, leaseSeconds, nowMs) {
      if (!isTask(task)) throw new Error('NEXUS_RPC_INVALID_TASK');
      return await call('nexus_start_task', {
        p_id: task.task_id, p_worker: worker, p_fencing_token: token, p_lease_seconds: leaseSeconds,
      }, true) === true;
    },
    async heartbeat(task, worker, token, leaseSeconds, nowMs) {
      if (!isTask(task)) throw new Error('NEXUS_RPC_INVALID_TASK');
      return await call('nexus_heartbeat_task', {
        p_id: task.task_id, p_worker: worker, p_fencing_token: token, p_lease_seconds: leaseSeconds,
      }, true) === true;
    },
    async finish(task, worker, token, success, outputRef, error, nowMs) {
      if (!isTask(task)) throw new Error('NEXUS_RPC_INVALID_TASK');
      return await call('nexus_finish_task', {
        p_id: task.task_id, p_worker: worker, p_fencing_token: token,
        p_success: success, p_output_ref: outputRef ?? null, p_error: error ?? null,
      }, true) === true;
    },
    async hasEffect(taskId, effectKey) {
      const id = `${taskId}:${effectKey}`.slice(0, 96);
      return (await config.store.listAudit()).some((event) => event.id === id);
    },
    async recordEffect(taskId, effectKey) {
      const id = `${taskId}:${effectKey}`.slice(0, 96);
      if ((await config.store.listAudit()).some((event) => event.id === id)) return false;
      await config.store.appendAudit({
        id, timestamp: new Date(now()).toISOString(), event: 'nexus.effect',
        actor: 'nexus-worker-rpc', detail: effectKey.slice(0, 512),
      });
      return true;
    },
    async audit(event) {
      const id = `${event.task_id}:${event.action}:${now()}`.slice(0, 96);
      await config.store.appendAudit({
        id, timestamp: new Date(now()).toISOString(), event: event.action.slice(0, 64),
        actor: 'nexus-worker-rpc', detail: `${event.outcome}:${event.detail}`.slice(0, 512),
      });
    },
  };
}
