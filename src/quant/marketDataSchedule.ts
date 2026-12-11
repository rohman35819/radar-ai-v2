/**
 * marketDataSchedule.ts — HAMBATAN 9 lanjutan: penjadwalan enam timeframe.
 *
 * Modul murni (tanpa timer, tanpa RPC, tanpa deployment). Menentukan kapan
 * candle tertutup boleh diambil, grace publication, idempotency per
 * symbol/timeframe/candle, dan backpressure. Aktivasi cron/worker produksi
 * tetap memerlukan persetujuan & verifikasi Divisi 05.
 */
import { QUALITY_TIMEFRAMES, QUALITY_TIMEFRAME_MS } from './marketDataQuality.ts';
import type { TimeframeId } from './quantEngine.ts';

export interface TimeframeScheduleRule {
  readonly timeframe: TimeframeId;
  readonly intervalMs: number;
  /** Tunggu setelah bar tertutup agar exchange selesai publikasi candle. */
  readonly graceMs: number;
}

export const TIMEFRAME_SCHEDULE: Readonly<Record<TimeframeId, TimeframeScheduleRule>> = {
  M5: { timeframe: 'M5', intervalMs: QUALITY_TIMEFRAME_MS.M5!, graceMs: 10_000 },
  M15: { timeframe: 'M15', intervalMs: QUALITY_TIMEFRAME_MS.M15!, graceMs: 15_000 },
  H1: { timeframe: 'H1', intervalMs: QUALITY_TIMEFRAME_MS.H1!, graceMs: 30_000 },
  H4: { timeframe: 'H4', intervalMs: QUALITY_TIMEFRAME_MS.H4!, graceMs: 60_000 },
  D1: { timeframe: 'D1', intervalMs: QUALITY_TIMEFRAME_MS.D1!, graceMs: 120_000 },
  W1: { timeframe: 'W1', intervalMs: QUALITY_TIMEFRAME_MS.W1!, graceMs: 300_000 },
};

/** Enam timeframe yang dijadwalkan; M30 sengaja tidak masuk cakupan Hambatan 9. */
export const SCHEDULED_TIMEFRAMES: readonly TimeframeId[] = QUALITY_TIMEFRAMES;

/** Bucket candle terakhir yang sudah tertutup pada waktu `now`. */
export function lastClosedBucket(timeframe: TimeframeId, now: number): number {
  const intervalMs = TIMEFRAME_SCHEDULE[timeframe].intervalMs;
  return Math.floor(now / intervalMs) * intervalMs - intervalMs;
}

/** Idempotency key stabil untuk satu candle per simbol/timeframe. */
export function scheduleKey(symbol: string, timeframe: TimeframeId, bucket: number): string {
  return `${symbol}|${timeframe}|${bucket}`;
}

export interface ScheduleJob {
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly bucket: number;
  readonly key: string;
  readonly intervalMs: number;
  readonly graceMs: number;
}

export interface SchedulePlanInput {
  readonly symbols: readonly string[];
  readonly now: number;
  /** Kunci yang sudah selesai/sedang diproses; digunakan gate idempotency. */
  readonly completedKeys?: ReadonlySet<string>;
  /** Backpressure: maksimum job yang dilepas per siklus. */
  readonly maxJobs?: number;
}

export interface SchedulePlan {
  readonly now: number;
  readonly jobs: readonly ScheduleJob[];
  readonly deferred: number;
  readonly scannedSymbols: number;
  readonly scannedSeries: number;
}

/**
 * Susun job yang benar-benar due. Urutan mengikuti urutan `symbols`
 * (koin besar di atas), lalu enam timeframe. Job yang belum melewati grace
 * atau sudah pernah diproses tidak dilepas.
 */
export function planUniverseSchedule(input: SchedulePlanInput): SchedulePlan {
  if (!Number.isFinite(input.now) || input.now <= 0) throw new Error('SCHEDULE_NOW_INVALID');
  const completed = input.completedKeys ?? new Set<string>();
  const limit = Number.isSafeInteger(input.maxJobs) && input.maxJobs! > 0 ? input.maxJobs! : 64;
  const jobs: ScheduleJob[] = [];
  let deferred = 0;
  let scannedSeries = 0;

  for (const symbol of input.symbols) {
    for (const timeframe of SCHEDULED_TIMEFRAMES) {
      scannedSeries += 1;
      const rule = TIMEFRAME_SCHEDULE[timeframe]!;
      const bucket = lastClosedBucket(timeframe, input.now);
      const key = scheduleKey(symbol, timeframe, bucket);
      const dueAt = bucket + rule.intervalMs + rule.graceMs;
      if (input.now < dueAt || completed.has(key)) continue;
      if (jobs.length >= limit) {
        deferred += 1;
        continue;
      }
      jobs.push({
        symbol, timeframe, bucket, key,
        intervalMs: rule.intervalMs, graceMs: rule.graceMs,
      });
    }
  }
  return {
    now: input.now,
    jobs,
    deferred,
    scannedSymbols: input.symbols.length,
    scannedSeries,
  };
}

/**
 * Ringkasan grace untuk dokumentasi/health. Bukan sinyal, bukan order.
 */
export function describeSchedule(): readonly string[] {
  return SCHEDULED_TIMEFRAMES.map((timeframe) => {
    const rule = TIMEFRAME_SCHEDULE[timeframe]!;
    return `${timeframe}:${rule.intervalMs}ms+grace:${rule.graceMs}ms`;
  });
}
