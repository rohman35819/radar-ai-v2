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

test('missing scoped RPC is reported as a deployment gap, not a platform outage', async () => {
  const { buildPlatformSnapshot } = await loadPlatformStatus();
  for (const code of ['PGRST202', '42883']) {
    const snapshot = buildPlatformSnapshot(null, { code });
    assert.equal(snapshot.status, 'PARTIAL');
    assert.equal(snapshot.registry_status, 'SCOPED_RPC_NOT_DEPLOYED');
    assert.equal(snapshot.registry_error_code, code);
    assert.doesNotMatch(JSON.stringify(snapshot), /"status":"UNAVAILABLE"/);
  }
});

test('owner-scoped registry response labels task counts as owner-only', async () => {
  const { buildPlatformSnapshot } = await loadPlatformStatus();
  const snapshot = buildPlatformSnapshot({
    generated_at: '2026-12-07T00:00:00Z',
    scope: 'owner',
    data_boundary: 'OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA',
    task_count: 8,
    audit_count: 3,
    runtime: { worker_enabled: true, paused: false, kill_switch: false, autonomy_stage: 1, max_concurrency: 1, daily_budget_usd: 0 },
    agents: [{ division_code: '04', name: 'Quant Trading Agent', status: 'approved', version: '1.0.0' }],
    tasks: [{ type: 'quant.analyze', status: 'succeeded' }]
  }, null);
  assert.equal(snapshot.status, 'VERIFIED');
  assert.equal(snapshot.registry_scope, 'OWNER_SCOPED');
  assert.equal(snapshot.task_scope, 'CURRENT_OWNER_ONLY');
  assert.equal(snapshot.owner_task_count, 8);
  assert.match(snapshot.scope_note, /must not be presented as platform-wide totals/);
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

test('NEXUS chat reads the JWT-owned scoped overview, not the global single-owner guard', () => {
  const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/nexus-chat/index.ts'), 'utf8');
  assert.match(source, /db\.rpc\("nexus_owner_scoped_platform_overview",\{p_owner_subject:owner\}\)/);
  assert.doesNotMatch(source, /db\.rpc\("nexus_agent_platform_overview"/);
  assert.match(source, /A VERIFIED snapshot is owner-scoped/);
});

test('scoped overview migration leaves the legacy global owner guard intact', () => {
  const scoped = fs.readFileSync(path.join(__dirname, '../supabase/nexus-migrations/20261207_0011_nexus_owner_scoped_platform_overview.sql'), 'utf8');
  assert.match(scoped, /create or replace function public\.nexus_owner_scoped_platform_overview\(p_owner_subject text\)/);
  assert.match(scoped, /where requested_by = p_owner_subject/);
  assert.match(scoped, /revoke all on function public\.nexus_owner_scoped_platform_overview\(text\) from public, anon, authenticated/);
  assert.doesNotMatch(scoped, /count\(distinct owner_subject\)/);
  assert.doesNotMatch(scoped, /alter function public\.nexus_agent_platform_overview/);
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
