/**
 * In-memory lease/fencing store for APM tests and offline simulation.
 * Production use requires the additive SQL store from PR #279; this class
 * never starts a scheduler and never contacts an exchange.
 */
import type { AuditEvent, ProtectionRecord } from '../protection/contracts.mts';
import { MemoryStorage } from '../protection/durable-store.mts';
import type { LeaseCapableStore } from '../protection/leased-worker.mts';
import type { LeaseGrant } from '../protection/sql-protection-store.mts';

interface Lease {
  readonly owner: string;
  readonly token: number;
  expires_at_ms: number;
}

export interface MemoryLeaseRecord {
  readonly key: string;
  readonly code: string;
  readonly summary: string;
  readonly state: string | null;
}

export class MemoryLeaseStore implements LeaseCapableStore {
  private readonly storage = new MemoryStorage();
  private readonly leases = new Map<string, Lease>();
  private readonly dead: MemoryLeaseRecord[] = [];
  private readonly auditEvents: Array<{ key: string; event: AuditEvent }> = [];
  private token = 0;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  read(key: string): string | null { return this.storage.read(key); }
  write(key: string, value: string): void { this.storage.write(key, value); }
  get pending_writes(): number { return 0; }
  get deadLetters(): readonly MemoryLeaseRecord[] { return this.dead; }
  get audits(): readonly { key: string; event: AuditEvent }[] { return this.auditEvents; }

  async load(key: string): Promise<ProtectionRecord | null> {
    const raw = this.read(key);
    if (raw === null) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed !== null && typeof parsed === 'object' ? parsed as ProtectionRecord : null;
    } catch { return null; }
  }

  async claim(key: string, worker: string, leaseSeconds: number, nowMs: number): Promise<LeaseGrant | null> {
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 300) return null;
    const current = this.leases.get(key);
    if (current && current.expires_at_ms > nowMs && current.owner !== worker) return null;
    this.token += 1;
    const grant: LeaseGrant = { token: this.token, worker, key, expires_at_ms: nowMs + leaseSeconds * 1000 };
    this.leases.set(key, { owner: worker, token: this.token, expires_at_ms: grant.expires_at_ms });
    return grant;
  }

  async heartbeat(key: string, worker: string, token: number, leaseSeconds: number): Promise<boolean> {
    const current = this.leases.get(key);
    if (!current || current.owner !== worker || current.token !== token
      || current.expires_at_ms <= this.now()) return false;
    current.expires_at_ms = this.now() + leaseSeconds * 1000;
    return true;
  }

  async release(key: string, worker: string, token: number): Promise<boolean> {
    const current = this.leases.get(key);
    if (!current || current.owner !== worker || current.token !== token) return false;
    this.leases.delete(key);
    return true;
  }

  async flush(): Promise<void> { /* memory writes are already durable for the process */ }

  async deadLetter(key: string, code: string, summary: string, state: string | null): Promise<boolean> {
    this.dead.push({ key, code, summary, state });
    return true;
  }

  async appendAudit(key: string, event: AuditEvent): Promise<boolean> {
    if (event.redacted !== true) return false;
    this.auditEvents.push({ key, event });
    return true;
  }
}
