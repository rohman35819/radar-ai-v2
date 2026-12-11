/**
 * depthSequence.ts — HAMBATAN 9 lanjutan: rekonsiliasi REST depth snapshot
 * dengan diff-depth WebSocket sequence.
 *
 * Modul murni/fail-closed, Rp0 (Binance public market data only). Tidak
 * membuka koneksi, tidak mengirim order, dan tidak mengubah runtime control.
 * Integrasi transport WS ke produksi masih memerlukan verifikasi Divisi 05.
 */

export const DEPTH_REASONS = {
  SNAPSHOT_INVALID: 'DEPTH_SNAPSHOT_INVALID',
  DIFF_INVALID: 'DEPTH_DIFF_INVALID',
  DIFF_STALE: 'DEPTH_DIFF_STALE',
  DIFF_GAP: 'DEPTH_DIFF_GAP',
  DIFF_ORPHAN: 'DEPTH_DIFF_ORPHAN',
} as const;

export type DepthReason = typeof DEPTH_REASONS[keyof typeof DEPTH_REASONS];

export interface DepthDiffEvent {
  /** U = first update id, u = last update id dari payload diff-depth. */
  readonly U: number;
  readonly u: number;
  readonly lastUpdateId?: number;
  readonly eventTime?: number;
}

export interface DepthSequenceState {
  readonly snapshotId: number;
  readonly lastProcessedU: number;
  readonly appliedEvents: number;
  readonly ok: true;
}

export interface DepthSequenceFailure {
  readonly ok: false;
  readonly reason: DepthReason;
  readonly state: DepthSequenceReadonly;
}

export type DepthSequenceReadonly = Readonly<{
  snapshotId: number | null;
  lastProcessedU: number | null;
  appliedEvents: number;
}>;

export interface DepthSequenceResult {
  readonly ok: boolean;
  readonly reason: DepthReason | null;
  readonly state: DepthSequenceReadonly;
}

function isSafeId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/**
 * Buffer diff yang tiba sebelum snapshot siap. Binance menyaratkan event
 * pertama memenuhi U <= snapshotId + 1 <= u; event berikutnya baru boleh di-apply.
 */
export class DepthSequenceGuard {
  private snapshotId: number | null = null;
  private lastProcessedU: number | null = null;
  private appliedEvents = 0;

  public getState(): DepthSequenceReadonly {
    return {
      snapshotId: this.snapshotId,
      lastProcessedU: this.lastProcessedU,
      appliedEvents: this.appliedEvents,
    };
  }

  public startFromSnapshot(lastUpdateId: unknown): DepthSequenceResult {
    if (!isSafeId(lastUpdateId)) {
      return { ok: false, reason: DEPTH_REASONS.SNAPSHOT_INVALID, state: this.getState() };
    }
    this.snapshotId = lastUpdateId;
    this.lastProcessedU = null;
    this.appliedEvents = 0;
    return { ok: true, reason: null, state: this.getState() };
  }

  public reset(): void {
    this.snapshotId = null;
    this.lastProcessedU = null;
    this.appliedEvents = 0;
  }

  public apply(event: unknown): DepthSequenceResult {
    if (this.snapshotId === null) {
      return { ok: false, reason: DEPTH_REASONS.SNAPSHOT_INVALID, state: this.getState() };
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      return { ok: false, reason: DEPTH_REASONS.DIFF_INVALID, state: this.getState() };
    }
    const record = event as Record<string, unknown>;
    const U = Number(record.U), u = Number(record.u);
    if (!isSafeId(U) || !isSafeId(u) || u < U) {
      return { ok: false, reason: DEPTH_REASONS.DIFF_INVALID, state: this.getState() };
    }
    if (this.lastProcessedU === null) {
      // Event pertama setelah REST snapshot harus menjembatani snapshotId + 1.
      if (U > this.snapshotId + 1 || u < this.snapshotId + 1) {
        return { ok: false, reason: DEPTH_REASONS.DIFF_ORPHAN, state: this.getState() };
      }
    } else if (U !== this.lastProcessedU + 1) {
      // U terlalu lama = duplikat; U terlalu jauh = sequence gap.
      return { ok: false, reason: U < this.lastProcessedU + 1 ? DEPTH_REASONS.DIFF_STALE : DEPTH_REASONS.DIFF_GAP, state: this.getState() };
    }
    this.lastProcessedU = u;
    this.appliedEvents += 1;
    return { ok: true, reason: null, state: this.getState() };
  }
}

/** Penjelas hasil untuk log/health; tidak memicu aksi eksekusi apa pun. */
export function describeDepthReason(reason: DepthReason | null): string {
  if (reason === null) return 'DEPTH_SEQUENCE_OK';
  switch (reason) {
    case DEPTH_REASONS.SNAPSHOT_INVALID: return 'REST snapshot lastUpdateId invalid; resnapshot required';
    case DEPTH_REASONS.DIFF_INVALID: return 'Diff-depth U/u invalid; drop event';
    case DEPTH_REASONS.DIFF_STALE: return 'Duplicate/stale diff; ignore event';
    case DEPTH_REASONS.DIFF_GAP: return 'Diff sequence gap; resync snapshot required';
    case DEPTH_REASONS.DIFF_ORPHAN: return 'First diff does not bridge REST snapshot; resnapshot required';
  }
}
