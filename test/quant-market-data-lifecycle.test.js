'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

async function loadUniverse() {
  return import('../src/quant/quantUniverse.ts');
}
async function loadDepth() {
  return import('../src/quant/depthSequence.ts');
}
async function loadSchedule() {
  return import('../src/quant/marketDataSchedule.ts');
}
async function loadQuality() {
  return import('../src/quant/marketDataQuality.ts');
}

test('scanner universe keeps large coins on top and appends scan-derived altcoins', async () => {
  const u = await loadUniverse();
  assert.deepEqual([...u.CORE_UNIVERSE], ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT']);
  assert.deepEqual([...u.SCANNED_UNIVERSE], ['ZECUSDT', 'ZETAUSDT']);
  assert.deepEqual([...u.QUANT_UNIVERSE], [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'ZECUSDT', 'ZETAUSDT',
  ]);
  assert.equal(u.assertCoreOrder(u.QUANT_UNIVERSE), true);
  assert.equal(u.assertCoreOrder([...u.SCANNED_UNIVERSE, ...u.CORE_UNIVERSE]), false);
  assert.deepEqual([...u.mergeUniverse(u.CORE_UNIVERSE, ['BTCUSDT', 'ZECUSDT', 'ZECUSDT'])], [
    ...u.CORE_UNIVERSE, 'ZECUSDT',
  ]);
  assert.deepEqual([...u.mergeUniverse(u.CORE_UNIVERSE, ['DOGE', 'ZETAUSDT'])], [
    ...u.CORE_UNIVERSE, 'ZETAUSDT',
  ]);

  const feeder = await import('../src/quant/quantFeeder.ts');
  assert.deepEqual([...feeder.DEFAULT_FEEDER_CONFIG.symbols], [...u.QUANT_UNIVERSE]);

  const proxy = require('../lib/quant-binance-proxy');
  assert.deepEqual([...proxy.SYMBOLS], [...u.QUANT_UNIVERSE]);
  assert.ok(proxy.INTERVALS.includes('1w'));

  const bundle = fs.readFileSync(path.join(ROOT, 'public/quant-live.js'), 'utf8');
  assert.match(bundle, /symbols:\["BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT","BNBUSDT","ZECUSDT","ZETAUSDT"\]/);
});

test('depth sequence guard bridges REST snapshot and ordered diff events', async () => {
  const d = await loadDepth();
  const guard = new d.DepthSequenceGuard();
  assert.equal(guard.apply({ U: 101, u: 105 }).reason, d.DEPTH_REASONS.SNAPSHOT_INVALID);

  assert.equal(guard.startFromSnapshot(100).ok, true);
  assert.equal(guard.apply({ U: 101, u: 103 }).ok, true);
  assert.equal(guard.apply({ U: 104, u: 107 }).ok, true);
  assert.equal(guard.getState().lastProcessedU, 107);
  assert.equal(guard.getState().appliedEvents, 2);
  assert.equal(guard.apply({ U: 107, u: 108 }).reason, d.DEPTH_REASONS.DIFF_STALE);
  assert.equal(guard.apply({ U: 110, u: 112 }).reason, d.DEPTH_REASONS.DIFF_GAP);
  assert.equal(guard.apply({ U: 105, u: 106 }).reason, d.DEPTH_REASONS.DIFF_STALE);
  assert.equal(guard.apply({ U: 20, u: 30 }).reason, d.DEPTH_REASONS.DIFF_STALE);
  assert.equal(guard.getState().appliedEvents, 2);
  assert.match(d.describeDepthReason(d.DEPTH_REASONS.DIFF_GAP), /resync snapshot/i);

  guard.reset();
  assert.equal(guard.startFromSnapshot(500).ok, true);
  assert.equal(guard.apply({ U: 498, u: 499 }).reason, d.DEPTH_REASONS.DIFF_ORPHAN);
  assert.equal(guard.apply({ U: 502, u: 505 }).reason, d.DEPTH_REASONS.DIFF_ORPHAN);
  assert.equal(guard.apply({ U: 499, u: 505 }).ok, true);
  assert.equal(guard.apply({ U: -1, u: 3 }).reason, d.DEPTH_REASONS.DIFF_INVALID);
  assert.equal(guard.apply(null).reason, d.DEPTH_REASONS.DIFF_INVALID);
});

test('six-timeframe schedule waits for closed-candle grace and honours idempotency and backpressure', async () => {
  const s = await loadSchedule();
  assert.deepEqual([...s.SCHEDULED_TIMEFRAMES], ['M5', 'M15', 'H1', 'H4', 'D1', 'W1']);
  assert.equal(s.TIMEFRAME_SCHEDULE.W1.intervalMs, 604_800_000);
  assert.equal(s.TIMEFRAME_SCHEDULE.M5.graceMs, 10_000);

  // 400 detik setelah boundary jam: semua grace enam timeframe terlewati.
  const now = 1_800_000_000_000 + 400_000;
  const bucket = s.lastClosedBucket('M5', now);
  assert.equal(bucket + 300_000 + 10_000 <= now, true);

  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
  const plan = s.planUniverseSchedule({ symbols, now });
  assert.equal(plan.scannedSymbols, 3);
  assert.equal(plan.scannedSeries, 18);
  assert.equal(plan.jobs.length, 18);
  assert.equal(plan.jobs[0].symbol, 'BTCUSDT');
  assert.equal(plan.jobs[0].timeframe, 'M5');
  assert.equal(plan.jobs[0].key, s.scheduleKey('BTCUSDT', 'M5', bucket));

  const idem = s.planUniverseSchedule({
    symbols, now, completedKeys: new Set([plan.jobs[0].key]),
  });
  assert.equal(idem.jobs.length, 17);
  assert.ok(!idem.jobs.some((job) => job.key === plan.jobs[0].key));

  const capped = s.planUniverseSchedule({ symbols, now, maxJobs: 4 });
  assert.equal(capped.jobs.length, 4);
  assert.equal(capped.deferred, 14);

  const early = Math.floor(now / 604_800_000) * 604_800_000 + 1;
  const notDue = s.planUniverseSchedule({ symbols: ['BTCUSDT'], now: early });
  assert.deepEqual(notDue.jobs, []);

  assert.throws(() => s.planUniverseSchedule({ symbols, now: Number.NaN }), /SCHEDULE_NOW_INVALID/);
  assert.equal(s.describeSchedule().length, 6);
});

test('quant-live paper-only bundle exposes W1 and keeps order controls closed', () => {
  const bundle = fs.readFileSync(path.join(ROOT, 'public/quant-live.js'), 'utf8');
  assert.match(bundle, /var B=\["M5","M15","M30","H1","H4","D1","W1"\]/);
  assert.match(bundle, /W1:\{binanceInterval:"1w",periodsPerYear:52,label:"Mingguan"\}/);
  assert.match(bundle, /Oe\(\)\{return\{M5:\[\],M15:\[\],M30:\[\],H1:\[\],H4:\[\],D1:\[\],W1:\[\]\}\}/);
  assert.match(bundle, /PAPER ONLY/);
  assert.doesNotMatch(bundle, /liveTrading:!0/);
  assert.doesNotMatch(bundle, /order_submission_enabled:!0/);
});

test('heuristic overrides are configurable but spread and depth cannot be loosened', async () => {
  const q = await loadQuality();
  const resolved = q.resolveQualityOptions({
    maxCloseJumpPct: 0.3,
    maxVolumeSpikeRatio: 40,
    maxCrossTimeframeDispersion: 0.6,
    maxSpreadBps: 500,
    minBookLiquidityUsd: 1,
  });
  assert.equal(resolved.maxCloseJumpPct, 0.3);
  assert.equal(resolved.maxVolumeSpikeRatio, 40);
  assert.equal(resolved.maxCrossTimeframeDispersion, 0.6);
  assert.equal(resolved.maxSpreadBps, 10);
  assert.equal(resolved.minBookLiquidityUsd, 250_000);
  assert.match(q.QUALITY_THRESHOLD_RATIONALE.maxCloseJumpPct, /50%/);
  assert.match(q.QUALITY_THRESHOLD_RATIONALE.minBookLiquidityUsd, /250\.000/);
});
