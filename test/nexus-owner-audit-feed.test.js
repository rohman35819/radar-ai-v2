'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migrationPath = '../supabase/nexus-migrations/20261210_0022_nexus_owner_audit_feed.sql';
const smokePath = '../supabase/nexus-migrations/tests/20261210_0022_nexus_owner_audit_feed_smoke.sql';
const chatPath = '../supabase/functions/nexus-chat/index.ts';

test('owner audit feed is service-role-only, bounded, and exposes sanitized owner-linked task history', () => {
  const sql = fs.readFileSync(path.join(__dirname, migrationPath), 'utf8');
  assert.match(sql, /create or replace function public\.nexus_owner_audit_feed/);
  assert.match(sql, /e\.actor_id = p_owner_subject/);
  assert.match(sql, /t\.requested_by = p_owner_subject/);
  assert.match(sql, /limit p_limit/);
  assert.match(sql, /limit 50/);
  assert.match(sql, /EXECUTION_FAILED_DETAILS_REDACTED/);
  assert.match(sql, /revoke all on function public\.nexus_owner_audit_feed\(text, integer\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.nexus_owner_audit_feed\(text, integer\) to service_role/);
  assert.doesNotMatch(sql, /to anon|to authenticated/i);
});

test('audit feed smoke verifies owner isolation, least privilege and failure-reason visibility', () => {
  const sql = fs.readFileSync(path.join(__dirname, smokePath), 'utf8');
  assert.match(sql, /owner-B/);
  assert.match(sql, /must_not_leak/);
  assert.match(sql, /risk_filter_rejected/);
  assert.match(sql, /EXECUTION_FAILED_DETAILS_REDACTED/);
  assert.match(sql, /set local role anon/);
  assert.match(sql, /set local role authenticated/);
});

test('NEXUS loads owner-scoped audit history into each fresh chat context and exposes a read-only audit action', () => {
  const source = fs.readFileSync(path.join(__dirname, chatPath), 'utf8');
  assert.match(source, /nexus_owner_audit_feed/);
  assert.match(source, /action === "audit_history"/);
  assert.match(source, /OWNER_ONLY/);
  assert.match(source, /AUDIT HISTORY/);
  assert.match(source, /No audit history is not evidence that no task was run/);
});

test('monitoring context preserves proposal-only and execution-disabled boundaries', () => {
  const source = fs.readFileSync(path.join(__dirname, chatPath), 'utf8');
  assert.match(source, /paper_trade=false/);
  assert.match(source, /execute_trade=false/);
  assert.match(source, /withdraw=false/);
  assert.match(source, /Do not change Kill Switch or autonomy stage/);
});
