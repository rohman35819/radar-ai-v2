/**
 * Autonomous Position Manager (APM) — bounded orchestration for existing positions.
 *
 * This module never opens a position. It only installs/reconciles protection for
 * positions that have a pre-authorized ExitPolicyV1. Unknown/manual positions
 * without an approved policy are surfaced but never modified.
 *
 * The caller supplies a read-only inventory source, durable state reader,
 * policy resolver and per-position ProtectionEngine factory. No scheduler,
 * exchange credentials, AI provider or live venue is created here.
 */
import {
  isExitPolicyV1,
  isPositionSnapshot,
  positionKey,
} from './contracts.mts';
import type {
  ExitPolicyV1,
  PositionSnapshot,
  ProtectionRecord,
} from './contracts.mts';
import type { ProtectionResult } from './protection-engine.mts';

export interface PositionInventorySource {
  listOpenPositions(): Promise<readonly PositionSnapshot[]>;
}

export interface ProtectionStateReader {
  load(key: string): ProtectionRecord | null;
}

export interface ManagedProtectionEngine {
  boot(policy: ExitPolicyV1): ProtectionRecord;
  getState(): ProtectionRecord | null;
  install(policy: ExitPolicyV1, snapshotOverride?: PositionSnapshot): Promise<ProtectionResult>;
  reconcile(): Promise<ProtectionResult>;
  pause(reason: string): void;
  resume(): void;
  killSwitch(active: boolean): void;
}

export interface AutonomousPositionManagerConfig {
  readonly inventory: PositionInventorySource;
  readonly store: ProtectionStateReader;
  readonly resolvePolicy: (snapshot: PositionSnapshot) => ExitPolicyV1 | null;
  readonly createEngine: (snapshot: PositionSnapshot) => ManagedProtectionEngine;
  readonly now?: () => number;
  readonly maxSnapshotAgeMs?: number;
  readonly maxPositions?: number;
}

export type PositionManagementAction =
  | 'installed'
  | 'reconciled'
  | 'closed'
  | 'skipped'
  | 'failed';

export interface PositionManagementItem {
  readonly key: string;
  readonly symbol: string;
  readonly side: string;
  readonly action: PositionManagementAction;
  readonly state: ProtectionRecord['state'] | null;
  readonly protected: boolean;
  readonly reasons: readonly string[];
}

export interface AutonomousPositionManagerReport {
  readonly status: 'ok' | 'degraded' | 'paused' | 'killed' | 'busy';
  readonly started_at: string;
  readonly completed_at: string;
  readonly observed_positions: number;
  readonly managed_positions: number;
  readonly protected_positions: number;
  readonly items: readonly PositionManagementItem[];
  readonly errors: readonly string[];
}

const EPS = 1e-9;

function iso(now: () => number): string {
  return new Date(now()).toISOString();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'UNKNOWN_POSITION_MANAGER_ERROR';
}

function item(
  snapshot: PositionSnapshot,
  action: PositionManagementAction,
  state: ProtectionRecord['state'] | null,
  protectedPosition: boolean,
  reasons: readonly string[] = [],
): PositionManagementItem {
  return {
    key: positionKey(snapshot.symbol, snapshot.side, snapshot.position_mode),
    symbol: snapshot.symbol,
    side: snapshot.side,
    action,
    state,
    protected: protectedPosition,
    reasons: [...reasons],
  };
}

/**
 * Manages only existing positions with explicit, validated exit policies.
 * Calls are serialized in-process; durable idempotency remains the engine/store's
 * responsibility across process restarts and multiple worker replicas.
 */
export class AutonomousPositionManager {
  private readonly config: AutonomousPositionManagerConfig;
  private readonly now: () => number;
  private readonly maxSnapshotAgeMs: number;
  private readonly maxPositions: number;
  private readonly engines = new Map<string, ManagedProtectionEngine>();
  private busy = false;
  private paused = false;
  private killed = false;

  constructor(config: AutonomousPositionManagerConfig) {
    this.config = config;
    this.now = config.now ?? Date.now;
    this.maxSnapshotAgeMs = config.maxSnapshotAgeMs ?? 15_000;
    this.maxPositions = config.maxPositions ?? 20;
    if (!Number.isInteger(this.maxSnapshotAgeMs) || this.maxSnapshotAgeMs < 1_000) {
      throw new Error('INVALID_MAX_SNAPSHOT_AGE');
    }
    if (!Number.isInteger(this.maxPositions) || this.maxPositions < 1 || this.maxPositions > 100) {
      throw new Error('INVALID_MAX_POSITIONS');
    }
  }

  status(): { readonly busy: boolean; readonly paused: boolean; readonly killed: boolean; readonly managed: number } {
    return { busy: this.busy, paused: this.paused, killed: this.killed, managed: this.engines.size };
  }

  pause(reason = 'APM_PAUSED'): void {
    this.paused = true;
    for (const engine of this.engines.values()) engine.pause(reason);
  }

  resume(): void {
    if (this.killed) throw new Error('KILL_SWITCH_ACTIVE');
    this.paused = false;
    for (const engine of this.engines.values()) engine.resume();
  }

  setKillSwitch(active: boolean): void {
    this.killed = active;
    if (active) this.paused = true;
    for (const engine of this.engines.values()) {
      engine.killSwitch(active);
      if (active) engine.pause('APM_KILL_SWITCH');
    }
  }

  /** One bounded reconciliation cycle. No order is sent without a policy. */
  async tick(): Promise<AutonomousPositionManagerReport> {
    const startedAt = iso(this.now);
    const items: PositionManagementItem[] = [];
    const errors: string[] = [];
    const report = (
      status: AutonomousPositionManagerReport['status'],
      observed = 0,
    ): AutonomousPositionManagerReport => ({
      status,
      started_at: startedAt,
      completed_at: iso(this.now),
      observed_positions: observed,
      managed_positions: items.filter((entry) => entry.action === 'installed' || entry.action === 'reconciled').length,
      protected_positions: items.filter((entry) => entry.protected).length,
      items: [...items],
      errors: [...errors],
    });

    if (this.killed) return report('killed');
    if (this.paused) return report('paused');
    if (this.busy) return report('busy');

    this.busy = true;
    try {
      const inventory = await this.config.inventory.listOpenPositions();
      if (!Array.isArray(inventory)) {
        errors.push('INVALID_POSITION_INVENTORY');
        return report('degraded');
      }
      if (inventory.length > this.maxPositions) {
        errors.push('POSITION_INVENTORY_LIMIT_EXCEEDED');
        return report('degraded', inventory.length);
      }

      const valid: PositionSnapshot[] = [];
      const counts = new Map<string, number>();
      for (const candidate of inventory) {
        if (!isPositionSnapshot(candidate) || candidate.quantity <= 0) {
          errors.push('INVALID_OR_FLAT_POSITION_SNAPSHOT');
          continue;
        }
        const key = positionKey(candidate.symbol, candidate.side, candidate.position_mode);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        valid.push(candidate);
      }

      const seen = new Set<string>();
      for (const snapshot of valid) {
        const key = positionKey(snapshot.symbol, snapshot.side, snapshot.position_mode);
        seen.add(key);
        if ((counts.get(key) ?? 0) > 1) {
          items.push(item(snapshot, 'failed', null, false, ['DUPLICATE_POSITION_IDENTITY']));
          errors.push(`DUPLICATE_POSITION_IDENTITY:${key}`);
          continue;
        }

        const age = this.now() - Date.parse(snapshot.observed_at);
        if (!Number.isFinite(age) || age < -1_000 || age > this.maxSnapshotAgeMs) {
          items.push(item(snapshot, 'skipped', null, false, ['STALE_OR_FUTURE_POSITION_SNAPSHOT']));
          errors.push(`STALE_OR_FUTURE_POSITION_SNAPSHOT:${key}`);
          continue;
        }

        try {
          const persisted = this.config.store.load(key);
          const policy = this.config.resolvePolicy(snapshot) ?? persisted?.policy ?? null;
          if (!policy) {
            items.push(item(snapshot, 'skipped', null, false, ['NO_PREAUTHORIZED_EXIT_POLICY']));
            errors.push(`UNMANAGED_POSITION_WITHOUT_POLICY:${key}`);
            continue;
          }
          if (!isExitPolicyV1(policy)
            || policy.symbol !== snapshot.symbol
            || policy.side !== snapshot.side
            || policy.position_mode !== snapshot.position_mode
            || policy.margin_mode !== snapshot.margin_mode) {
            items.push(item(snapshot, 'failed', persisted?.state ?? null, false, ['EXIT_POLICY_POSITION_MISMATCH']));
            errors.push(`EXIT_POLICY_POSITION_MISMATCH:${key}`);
            continue;
          }
          if (policy.planned_quantity + EPS < snapshot.quantity) {
            items.push(item(snapshot, 'failed', persisted?.state ?? null, false, ['POSITION_EXCEEDS_PREAUTHORIZED_QUANTITY']));
            errors.push(`POSITION_EXCEEDS_PREAUTHORIZED_QUANTITY:${key}`);
            continue;
          }

          let engine = this.engines.get(key);
          if (!engine) {
            engine = this.config.createEngine(snapshot);
            this.engines.set(key, engine);
          }
          const booted = engine.boot(policy);
          if (booted.state === 'SAFE_MODE') {
            items.push(item(snapshot, 'failed', booted.state, false, ['ENGINE_BOOTED_IN_SAFE_MODE']));
            errors.push(`ENGINE_BOOTED_IN_SAFE_MODE:${key}`);
            continue;
          }

          const result = persisted
            ? await engine.reconcile()
            : await engine.install(policy, snapshot);
          const current = engine.getState();
          const protectedPosition = result.protected && result.protected_quantity + EPS >= snapshot.quantity;
          const failed = !result.ok || !protectedPosition;
          const reasons = failed
            ? [...result.reasons, ...(protectedPosition ? [] : ['PROTECTION_NOT_CONFIRMED_FOR_REMAINING_QUANTITY'])]
            : [...result.reasons];
          items.push(item(snapshot, failed ? 'failed' : persisted ? 'reconciled' : 'installed',
            current?.state ?? result.state, protectedPosition, reasons));
          if (failed) errors.push(`POSITION_NOT_PROTECTED:${key}`);
        } catch (error) {
          items.push(item(snapshot, 'failed', this.engines.get(key)?.getState()?.state ?? null, false, [errorText(error)]));
          errors.push(`POSITION_MANAGEMENT_FAILED:${key}`);
        }
      }

      // Reconcile previously managed positions missing from a successful inventory.
      // If inventory itself failed, this section is never reached; absence is not
      // interpreted as a flat position unless the inventory read succeeded.
      for (const [key, engine] of this.engines.entries()) {
        if (seen.has(key)) continue;
        try {
          const result = await engine.reconcile();
          const state = engine.getState()?.state ?? result.state;
          if (state === 'CLOSED_CONFIRMED') {
            this.engines.delete(key);
            items.push({
              key, symbol: key.split('|')[0] ?? 'UNKNOWN', side: key.split('|')[1] ?? 'UNKNOWN',
              action: 'closed', state, protected: false, reasons: [...result.reasons],
            });
          } else {
            const safe = result.ok && result.protected;
            items.push({
              key, symbol: key.split('|')[0] ?? 'UNKNOWN', side: key.split('|')[1] ?? 'UNKNOWN',
              action: safe ? 'reconciled' : 'failed', state,
              protected: result.protected, reasons: [...result.reasons],
            });
            if (!safe) errors.push(`MISSING_POSITION_RECONCILIATION_FAILED:${key}`);
          }
        } catch {
          items.push({
            key, symbol: key.split('|')[0] ?? 'UNKNOWN', side: key.split('|')[1] ?? 'UNKNOWN',
            action: 'failed', state: engine.getState()?.state ?? null,
            protected: false, reasons: ['MISSING_POSITION_RECONCILIATION_FAILED'],
          });
          errors.push(`MISSING_POSITION_RECONCILIATION_FAILED:${key}`);
        }
      }

      return report(errors.length === 0 ? 'ok' : 'degraded', inventory.length);
    } catch (error) {
      errors.push(`POSITION_INVENTORY_UNAVAILABLE:${errorText(error)}`);
      return report('degraded');
    } finally {
      this.busy = false;
    }
  }
}
