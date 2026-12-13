/**
 * Database adapter for the private `radar_pm` schema.
 *
 * Every mutating call passes a fencing token obtained from `radar_pm.claim`.
 * The SQL functions enforce the fence inside the same transaction/statement
 * that changes balance or position state, so a stale worker cannot write.
 * This class contains no business logic: decisions live in `exit-plan.mts`.
 */
import type {
  PmAccount, PmApplyResult, PmDashboard, PmDb, PmExit, PmFence, PmPosition, PmProposal,
} from './contracts.mts';

export interface PmQueryExecutor {
  query(sql: string, params?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
}

function asValue<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) as T; } catch { return null; }
  }
  if (typeof raw === 'object') return raw as T;
  return null;
}

function asBoolean(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw === 't' || raw === 'true';
  return raw === 1;
}

export class SqlPositionLedger implements PmDb {
  private readonly executor: PmQueryExecutor;

  constructor(executor: PmQueryExecutor) {
    if (!executor || typeof executor.query !== 'function') throw new Error('PM_SQL_EXECUTOR_INVALID');
    this.executor = executor;
  }

  private async scalar(sql: string, params: readonly unknown[] = []): Promise<unknown> {
    const rows = await this.executor.query(sql, params);
    const first = rows[0];
    if (!first) return null;
    const values = Object.values(first);
    return values[0] ?? null;
  }

  async readSafety(): Promise<PmAccount> {
    const result = asValue<PmAccount>(await this.scalar('SELECT radar_pm.safety() AS result'));
    if (!result) throw new Error('PM_ACCOUNT_UNAVAILABLE');
    return result;
  }

  async listOpenPositions(): Promise<readonly PmPosition[]> {
    const result = asValue<PmPosition[]>(await this.scalar('SELECT radar_pm.open_positions() AS result'));
    if (!result) return [];
    return result;
  }

  async getPosition(planId: string): Promise<PmPosition | null> {
    return asValue<PmPosition>(await this.scalar('SELECT radar_pm.position($1) AS result', [planId]));
  }

  async recordProposal(record: PmProposal): Promise<{ readonly status: 'recorded' | 'duplicate' | 'rejected'; readonly reason: string }> {
    const result = asValue<{ status: string; reason?: string }>(await this.scalar(
      'SELECT radar_pm.record_proposal($1::jsonb) AS result', [JSON.stringify(record)]));
    if (!result || !['recorded', 'duplicate', 'rejected'].includes(result.status)) {
      throw new Error('PM_PROPOSAL_WRITE_FAILED');
    }
    return { status: result.status as 'recorded' | 'duplicate' | 'rejected', reason: result.reason ?? '' };
  }

  async openPosition(position: PmPosition, fence: PmFence): Promise<{ readonly status: 'opened' | 'duplicate' | 'rejected'; readonly reason: string }> {
    const result = asValue<{ status: string; reason?: string }>(await this.scalar(
      'SELECT radar_pm.open_position($1::jsonb, $2, $3::bigint) AS result',
      [JSON.stringify(position), fence.worker, fence.token]));
    if (!result || !['opened', 'duplicate', 'rejected'].includes(result.status)) throw new Error('PM_OPEN_WRITE_FAILED');
    return { status: result.status as 'opened' | 'duplicate' | 'rejected', reason: result.reason ?? '' };
  }

  async applyExits(planId: string, exits: readonly PmExit[], fence: PmFence): Promise<PmApplyResult> {
    const result = asValue<PmApplyResult>(await this.scalar(
      'SELECT radar_pm.apply_exits($1, $2::jsonb, $3, $4::bigint) AS result',
      [planId, JSON.stringify(exits), fence.worker, fence.token]));
    if (!result || !['applied', 'duplicate', 'rejected'].includes(result.status)) throw new Error('PM_EXIT_WRITE_FAILED');
    return {
      status: result.status,
      accepted: result.accepted ?? [],
      duplicates: result.duplicates ?? [],
      rejected: result.rejected ?? [],
      position: result.position ?? null,
    };
  }

  async setTrailingStop(planId: string, stopPrice: number, fence: PmFence): Promise<{ readonly status: 'updated' | 'unchanged' | 'rejected'; readonly reason: string }> {
    const result = asValue<{ status: string; reason?: string }>(await this.scalar(
      'SELECT radar_pm.set_trailing_stop($1, $2::numeric, $3, $4::bigint) AS result',
      [planId, stopPrice, fence.worker, fence.token]));
    if (!result || !['updated', 'unchanged', 'rejected'].includes(result.status)) throw new Error('PM_TRAILING_WRITE_FAILED');
    return { status: result.status as 'updated' | 'unchanged' | 'rejected', reason: result.reason ?? '' };
  }

  async claim(key: string, worker: string, leaseSeconds: number, nowMs: number): Promise<PmFence | null> {
    const result = asValue<{ token: number; expires_at_ms: number }>(await this.scalar(
      'SELECT radar_pm.claim($1, $2, $3, $4::bigint) AS result',
      [key, worker, leaseSeconds, Math.trunc(nowMs)]));
    if (!result || !Number.isFinite(Number(result.token))) return null;
    return {
      key, worker, token: Number(result.token),
      expires_at_ms: Number(result.expires_at_ms) || nowMs + leaseSeconds * 1000,
    };
  }

  async renew(fence: PmFence, nowMs: number): Promise<boolean> {
    const result = await this.scalar('SELECT radar_pm.renew($1, $2, $3::bigint, $4::bigint) AS result',
      [fence.key, fence.worker, fence.token, Math.trunc(nowMs)]);
    const value = asValue<{ ok: boolean }>(result);
    if (value && typeof value.ok === 'boolean') return value.ok;
    return asBoolean(result);
  }

  async release(fence: PmFence): Promise<boolean> {
    return asBoolean(await this.scalar('SELECT radar_pm.release($1, $2, $3::bigint) AS result',
      [fence.key, fence.worker, fence.token]));
  }

  async listEvents(limit: number): Promise<readonly PmExit[]> {
    const result = asValue<PmExit[]>(await this.scalar('SELECT radar_pm.events($1) AS result', [limit]));
    return result ?? [];
  }

  async dashboard(marks: Readonly<Record<string, number>>): Promise<PmDashboard> {
    const result = asValue<PmDashboard>(await this.scalar(
      'SELECT radar_pm.dashboard($1::jsonb) AS result', [JSON.stringify(marks)]));
    if (!result) throw new Error('PM_DASHBOARD_UNAVAILABLE');
    return result;
  }
}
