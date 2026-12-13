/**
 * Server-side durable storage adapter for the protection engine (Divisi 06).
 *
 * The SQL backend is injected. All mutations go through additive RPCs from
 * db/migrations/004_protection_durable_state.sql: compare-and-swap revision,
 * lease/fencing token, first-ack-wins idempotency and append-only audit.
 *
 * The engine's StorageAdapter is synchronous, so reads use a cache loaded at
 * startup and writes are queued; flush() must be awaited by the worker after
 * each tick. A queued write is not reported durable until flush() resolves.
 */
import type { AuditEvent, ProtectionRecord } from './contracts.mts';
import { isProtectionRecord, scrubString } from './contracts.mts';
import type { StorageAdapter } from './durable-store.mts';

export interface SqlExecutor {
  query(text: string, params: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
}

export interface LeaseGrant {
  readonly token: number;
  readonly worker: string;
  readonly key: string;
  readonly expires_at_ms: number;
}

/** jsonb may arrive as an object or as text depending on the driver. */
function asJson(value: unknown): unknown {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value ?? null;
}

function canonicalRecord(value: unknown): string | null {
  const parsed = asJson(value);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(parsed);
  return isProtectionRecord(parsed) ? text : null;
}

export class SqlProtectionStore implements StorageAdapter {
  private readonly executor: SqlExecutor;
  private readonly cache = new Map<string, string | null>();
  private readonly revisions = new Map<string, number>();
  /** Keys with an authoritative checkpoint, learned from load or initialize. */
  private readonly initializedKeys = new Set<string>();
  /** Lease identity learned from claim/heartbeat; every queued write is fenced. */
  private readonly lease = new Map<string, { worker: string; token: number }>();
  /** Once a key has been leased, it must never fall back to unfenced CAS writes. */
  private readonly leaseRequired = new Set<string>();
  private pending: Array<() => Promise<void>> = [];

  constructor(executor: SqlExecutor) { this.executor = executor; }

  /** Load authoritative state before the engine boots; corrupt state is rejected. */
  async load(key: string): Promise<ProtectionRecord | null> {
    const rows = await this.executor.query(
      'SELECT radar_protection.load_checkpoint($1) AS checkpoint', [key]);
    const checkpoint = asJson(rows[0]?.checkpoint);
    if (checkpoint === null || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) {
      this.cache.set(key, null);
      this.revisions.set(key, 0);
      this.initializedKeys.delete(key);
      return null;
    }
    const raw = (checkpoint as Record<string, unknown>).state;
    const text = canonicalRecord(raw);
    if (text === null) {
      // A present-but-invalid checkpoint is corruption, not a new position.
      // Never let the engine replace it with a fresh empty protection record.
      throw new Error('DURABLE_STATE_INVALID');
    }
    const revision = Number((checkpoint as Record<string, unknown>).revision ?? 0);
    if (!Number.isFinite(revision) || revision < 0) throw new Error('DURABLE_REVISION_INVALID');
    this.cache.set(key, text);
    this.revisions.set(key, revision);
    // A restored revision-0 checkpoint is authoritative; it must never be
    // re-initialized by the next write after a crash/restart.
    this.initializedKeys.add(key);
    return JSON.parse(text) as ProtectionRecord;
  }

  /**
   * Bootstrap a genuinely new position with a validated record. Never used to
   * replace corrupt or missing state: boot() must fail closed in that case.
   */
  async initialize(key: string, record: ProtectionRecord): Promise<boolean> {
    if (!isProtectionRecord(record) || record.position_key !== key) {
      throw new Error('REFUSE_TO_INITIALIZE_INVALID_STATE');
    }
    const rows = await this.executor.query(
      'SELECT radar_protection.initialize_state($1,$2::jsonb) AS ok', [key, JSON.stringify(record)]);
    const ok = rows[0]?.ok === true;
    if (ok) {
      this.cache.set(key, JSON.stringify(record));
      this.revisions.set(key, 0);
      this.initializedKeys.add(key);
    } else {
      // Lost an initialize race: adopt the winner's authoritative state.
      await this.load(key);
    }
    return ok;
  }

  read(key: string): string | null { return this.cache.get(key) ?? null; }

  write(key: string, value: string): void {
    this.cache.set(key, value);
    const expected = this.revisions.get(key) ?? 0;
    // Reserve the next revision now so several writes queued before flush are
    // applied in order instead of racing on the same expected revision.
    this.revisions.set(key, expected + 1);
    this.pending.push(async () => {
      if (expected === 0 && !this.initializedKeys.has(key)) {
        const init = await this.executor.query(
          'SELECT radar_protection.initialize_state($1,$2::jsonb) AS ok', [key, value]);
        if (init[0]?.ok !== true && init[0]?.ok !== false) throw new Error('STATE_INIT_FAILED');
        if (init[0]?.ok === false) {
          await this.load(key);
          throw new Error('CAS_REVISION_CONFLICT');
        }
        this.initializedKeys.add(key);
      }
      const held = this.lease.get(key);
      // A failed heartbeat/release removes the live grant. Do not silently
      // downgrade this key to the legacy three-argument CAS-only RPC: queued
      // writes from a former lease holder must fail closed.
      if (this.leaseRequired.has(key) && !held) throw new Error('LEASE_FENCE_REQUIRED');
      const rows = await this.executor.query(
        'SELECT radar_protection.save_state($1, $2::jsonb, $3, $4, $5) AS revision',
        held ? [key, value, expected, held.worker, held.token] : [key, value, expected]);
      const revision = rows[0]?.revision;
      if (revision === null || revision === undefined) throw new Error('CAS_REVISION_CONFLICT');
      this.revisions.set(key, Number(revision));
    });
  }

  /**
   * Persist queued writes in order. On any failure the cache and revision are
   * resynchronised from the authoritative store before the error is rethrown,
   * so a retry can never overwrite newer state with a stale revision.
   */
  async flush(): Promise<void> {
    const queued = this.pending;
    this.pending = [];
    for (const write of queued) {
      try { await write(); }
      catch (error) {
        await this.resyncAll();
        throw error;
      }
    }
  }

  private async resyncAll(): Promise<void> {
    for (const key of this.cache.keys()) await this.load(key);
  }

  get pending_writes(): number { return this.pending.length; }

  async claim(key: string, worker: string, leaseSeconds: number, nowMs: number): Promise<LeaseGrant | null> {
    // Mark the key as lease-required before the claim. If a live owner wins the
    // race and claim_position returns NULL, this store must never downgrade a
    // queued write to the unfenced three-argument CAS path: that would let a
    // non-owner overwrite the live owner's state with a matching revision.
    this.leaseRequired.add(key);
    const rows = await this.executor.query(
      'SELECT radar_protection.claim_position($1, $2, $3) AS fencing_token', [key, worker, leaseSeconds]);
    const token = rows[0]?.fencing_token;
    if (token === null || token === undefined) return null;
    this.lease.set(key, { worker, token: Number(token) });
    return { token: Number(token), worker, key, expires_at_ms: nowMs + leaseSeconds * 1000 };
  }

  async heartbeat(key: string, worker: string, token: number, leaseSeconds: number): Promise<boolean> {
    const rows = await this.executor.query(
      'SELECT radar_protection.heartbeat_position($1, $2, $3, $4) AS ok', [key, worker, token, leaseSeconds]);
    const ok = rows[0]?.ok === true;
    if (ok) this.lease.set(key, { worker, token });
    else this.lease.delete(key);
    return ok;
  }

  async release(key: string, worker: string, token: number): Promise<boolean> {
    const rows = await this.executor.query(
      'SELECT radar_protection.release_position($1, $2, $3) AS ok', [key, worker, token]);
    const ok = rows[0]?.ok === true;
    if (ok) this.lease.delete(key);
    return ok;
  }

  /** First acknowledgement wins: duplicate client order IDs never overwrite. */
  async markIdempotency(key: string, clientOrderId: string, generation: number,
    role: string, status: 'pending' | 'completed' | 'failed', ack: unknown): Promise<boolean> {
    const payload = scrubString(JSON.stringify(ack ?? null));
    const rows = await this.executor.query(
      'SELECT radar_protection.mark_idempotency($1,$2,$3,$4,$5,$6::jsonb) AS ok',
      [key, clientOrderId, generation, role, status, payload]);
    return rows[0]?.ok === true;
  }

  /** Append-only, always redacted, always bound to the actual position key. */
  async appendAudit(key: string, event: AuditEvent): Promise<boolean> {
    if (event.redacted !== true) throw new Error('AUDIT_NOT_REDACTED');
    const rows = await this.executor.query(
      'SELECT radar_protection.append_audit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13) AS ok',
      [event.event_id, key, event.at, event.actor, event.state_from, event.state_to,
        event.policy_id, event.request_id, event.action, event.decision,
        JSON.stringify(event.reasons), JSON.stringify(event.evidence ?? null),
        scrubString(event.provenance_ref)]);
    return rows[0]?.ok === true;
  }

  /** Dead-letter entries are scrubbed: exchange errors must not leak secrets. */
  async deadLetter(key: string, code: string, summary: string, state: string | null): Promise<boolean> {
    const rows = await this.executor.query(
      'SELECT radar_protection.dead_letter($1,$2,$3,$4::jsonb) AS ok',
      [key, scrubString(code), scrubString(summary), state === null ? 'null' : scrubString(state)]);
    return rows[0]?.ok === true;
  }
}
