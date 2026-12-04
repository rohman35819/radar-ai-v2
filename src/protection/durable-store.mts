/**
 * Durable, versioned state and immutable audit records (Divisi 07 contract).
 *
 * The storage backend is injected: process memory for tests, a server-side
 * atomic store in production. No credential is ever part of a stored record.
 */
import type { AuditEvent, ExchangeAck, ProtectionRecord } from './contracts.mts';
import { isProtectionRecord, redact } from './contracts.mts';

export interface StorageAdapter {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

export class MemoryStorage implements StorageAdapter {
  private readonly data = new Map<string, string>();
  read(key: string): string | null { return this.data.get(key) ?? null; }
  write(key: string, value: string): void { this.data.set(key, value); }
  snapshot(): Readonly<Record<string, string>> { return Object.fromEntries(this.data); }
}

const AUDIT_LIMIT = 200;

export class DurableStateStore {
  private readonly storage: StorageAdapter;
  constructor(storage: StorageAdapter) { this.storage = storage; }

  has(key: string): boolean { return this.storage.read(key) !== null; }

  load(key: string): ProtectionRecord | null {
    const raw = this.storage.read(key);
    if (raw === null) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return isProtectionRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Corrupt or unversioned input is never silently upgraded. */
  loadOrThrow(key: string): ProtectionRecord {
    const record = this.load(key);
    if (!record) throw new Error('DURABLE_STATE_INVALID_OR_MISSING');
    return record;
  }

  save(record: ProtectionRecord): void {
    if (!isProtectionRecord(record)) throw new Error('REFUSE_TO_SAVE_INVALID_STATE');
    this.storage.write(record.position_key, JSON.stringify(record));
  }

  append(record: ProtectionRecord, event: AuditEvent): ProtectionRecord {
    if (event.redacted !== true) throw new Error('AUDIT_NOT_REDACTED');
    const next: ProtectionRecord = { ...record, audit: [event, ...record.audit].slice(0, AUDIT_LIMIT) };
    this.save(next);
    return next;
  }

  static markIdempotency(
    record: ProtectionRecord,
    key: string,
    status: 'pending' | 'completed' | 'failed',
    ack: ExchangeAck | null,
    at: string = new Date().toISOString(),
  ): ProtectionRecord {
    return { ...record, idempotency: {
      ...record.idempotency,
      [key]: { key, status, result_ack: ack, created_at: at },
    } };
  }

  /** Used when serializing any exchange error into an audit reason. */
  static safeReason(error: unknown): string {
    return redact({ message: error instanceof Error ? error.message : String(error) }).slice(0, 200);
  }
}
