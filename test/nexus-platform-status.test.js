'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadPlatformStatus = () => import('../supabase/functions/nexus-chat/platform-status.mjs');

test('registry access failure is partial, not a platform-wide outage', async () => {
  const { buildPlatformSnapshot } = await loadPlatformStatus();
  const snapshot = buildPlatformSnapshot(null, { code: '42501', message: 'forbidden' });
  assert.equal(snapshot.status, 'PARTIAL');
  assert.equal(snapshot.registry_status, 'ACCESS_SCOPE_BLOCKED');
  assert.equal(snapshot.registry_error_code, '42501');
  assert.match(snapshot.note, /not evidence that RADAR AI.*unavailable/i);
  assert.doesNotMatch(JSON.stringify(snapshot), /"status":"UNAVAILABLE"/);
});

test('successful registry response retains verified agent, task and safety fields', async () => {
  const { buildPlatformSnapshot } = await loadPlatformStatus();
  const snapshot = buildPlatformSnapshot({
    generated_at: '2026-12-07T00:00:00Z',
    runtime: { worker_enabled: false, paused: true, kill_switch: true, daily_budget_usd: 0 },
    agents: [{ division_code: '04', name: 'Quant Trading Agent', status: 'approved', version: '1.0.0' }],
    tasks: [{ type: 'quant.analyze', status: 'succeeded' }, { type: 'system.healthcheck', status: 'failed' }]
  }, null);
  assert.equal(snapshot.status, 'VERIFIED');
  assert.deepEqual(snapshot.registered_agents, [{ division: '04', name: 'Quant Trading Agent', status: 'approved', version: '1.0.0' }]);
  assert.deepEqual(snapshot.task_queue, { 'quant.analyze:succeeded': 1, 'system.healthcheck:failed': 1 });
  assert.equal(snapshot.live_orders, 'OFF');
  assert.equal(snapshot.withdrawals, 'PROHIBITED');
});

test('NEXUS system prompt forbids generalizing registry failures', () => {
  const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/nexus-chat/index.ts'), 'utf8');
  assert.match(source, /PLATFORM STATUS HONESTY/);
  assert.match(source, /Do not ask BOS to name a division or agent solely because the registry lookup failed/);
  assert.match(source, /buildPlatformSnapshot\(platformOverview,platformOverviewError\)/);
});

 
test('deterministic response guard replaces platform-wide outage claims when registry is partial', async () => {
  const { guardPlatformClaims } = await loadPlatformStatus();
  const snapshot = { status: 'PARTIAL', registry_error_code: '42501' };
  const oldOutage = 'Seluruh sistem UNAVAILABLE. Semua antrian tidak dapat memproses tugas.';
  const guarded = guardPlatformClaims(oldOutage, snapshot);
  assert.match(guarded, /tidak memiliki bukti bahwa seluruh RADAR AI sedang UNAVAILABLE/i);
  assert.match(guarded, /42501/);
  assert.doesNotMatch(guarded, /Semua antrian tidak dapat memproses/);
});

test('deterministic response guard blocks false no-work claims caused by registry access failure', async () => {
  const { guardPlatformClaims } = await loadPlatformStatus();
  const snapshot = { status: 'PARTIAL', registry_error_code: '42501' };
  const oldClaim = 'Tidak ada tugas atau pekerjaan yang berhasil dijalankan karena platform UNAVAILABLE.';
  const guarded = guardPlatformClaims(oldClaim, snapshot);
  assert.match(guarded, /belum dapat memastikan seluruh agen\/divisi/i);
  assert.doesNotMatch(guarded, /Tidak ada tugas atau pekerjaan yang berhasil dijalankan/);
});

test('deterministic response guard preserves normal model answer when snapshot is verified', async () => {
  const { guardPlatformClaims } = await loadPlatformStatus();
  const answer = 'Bos Besar, Division 04 Quant Trading Agent terdaftar.';
  assert.equal(guardPlatformClaims(answer, { status: 'VERIFIED' }), answer);
});
