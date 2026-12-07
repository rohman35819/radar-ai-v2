'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('approval migration is fail-closed and owner-subject bound', () => {
  const sql = read('supabase/nexus-migrations/20261207_0014_nexus_agent_approval_gate.sql');
  assert.match(sql, /create table if not exists nexus\.owner_subject_registry/);
  assert.match(sql, /force row level security/);
  assert.match(sql, /revoke all on table nexus\.owner_subject_registry from public,anon,authenticated/);
  assert.match(sql, /owner subject not authorized' using errcode = '42501'/);
  assert.match(sql, /if exists \(select 1 from nexus\.owner_subject_registry\) then return false/);
  assert.match(sql, /owner subject not authorized/);
});

test('approval gate validates capabilities, versions, transitions and immutable audit', () => {
  const sql = read('supabase/nexus-migrations/20261207_0014_nexus_agent_approval_gate.sql');
  assert.match(sql, /p_decision not in \('approve','disable','reject'\)/);
  assert.match(sql, /char_length\(p_reason\) not between 3 and 1200/);
  assert.match(sql, /v_agent\.version <> p_expected_version/);
  assert.match(sql, /failed allowlist validation/);
  assert.match(sql, /before update or delete on nexus\.audit_events/);
  assert.match(sql, /agent\.approval_decision/);
});

test('all eight divisions gain description, allowed tasks and honest validation status', () => {
  const sql = read('supabase/nexus-migrations/20261207_0014_nexus_agent_approval_gate.sql');
  for (const code of ['01', '02', '03', '04', '05', '06', '07']) {
    assert.ok(sql.includes(`when '${code}' then`), `division ${code} metadata missing`);
  }
  assert.match(sql, /else 'Procurement & Infrastructure Agent'/);
  assert.match(sql, /'allowed_tasks'/);
  assert.match(sql, /'validation_status'/);
  assert.match(sql, /PENDING_OWNER_APPROVAL/);
  assert.match(sql, /Division 04 must remain the only approved agent/);
  assert.match(sql, /each division must have an approved read-only skill descriptor/);
});

test('NEXUS chat derives owner from JWT and never accepts an owner id in JSON', () => {
  const source = read('supabase/functions/nexus-chat/index.ts');
  assert.match(source, /if\(action==="agent_decision"\)/);
  assert.match(source, /if\(action==="agent_registry"\)/);
  assert.match(source, /if\(action==="owner_bootstrap"\)/);
  assert.match(source, /p_owner_subject:owner,p_agent_id:agentId/);
  assert.match(source, /confirmation!=="BOOTSTRAP_OWNER"/);
  assert.match(source, /anonymous_jwt assurance honestly/);
  assert.doesNotMatch(source, /p_owner_subject:body\.owner/);
});
