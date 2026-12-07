'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('preflight accepts only the unactivated initial production state', () => {
  const sql = read('supabase/nexus-migrations/20261207_activation_preflight.sql');
  assert.match(sql, /refusing double apply/);
  assert.match(sql, /to_regclass\('nexus\.owner_subject_registry'\)/);
  assert.match(sql, /Division 04/);
  assert.match(sql, /v_budget is distinct from 0 or v_concurrency is distinct from 1/);
  assert.match(sql, /execute_trade/);
  assert.match(sql, /withdraw/);
  assert.doesNotMatch(sql, /insert into|update nexus|delete from/);
});

test('bootstrap hardening requires an administrator-granted subject', () => {
  const sql = read('supabase/nexus-migrations/20261207_0015_nexus_owner_bootstrap_hardening.sql');
  assert.match(sql, /create table if not exists nexus\.owner_bootstrap_grant/);
  assert.match(sql, /revoke all on table nexus\.owner_bootstrap_grant from public,anon,authenticated/);
  assert.match(sql, /not exists \(select 1 from nexus\.owner_bootstrap_grant where subject = p_subject\)/);
  assert.match(sql, /subject is not authorized for owner bootstrap' using errcode = '42501'/);
  assert.match(sql, /reviewed_bootstrap_grant/);
  assert.doesNotMatch(sql, /p_subject from request|body\.owner/);
});

test('rollback preserves audit, task results, messages and conversations', () => {
  const sql = read('supabase/nexus-migrations/20261207_activation_rollback.sql');
  for (const table of ['audit_events', 'task_results', 'messages', 'conversations']) {
    assert.doesNotMatch(sql, new RegExp(`delete from nexus\\.${table}`, 'i'));
  }
  assert.match(sql, /drop function if exists public\.nexus_owner_agent_decision/);
  assert.match(sql, /drop table if exists nexus\.owner_subject_registry/);
  assert.match(sql, /owner_bootstrap_grant/);
});
