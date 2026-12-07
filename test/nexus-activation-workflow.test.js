'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('activation workflow is owner-dispatched, pinned and environment-gated', () => {
  const yml = read('.github/workflows/nexus-agent-platform-activation.yml');
  assert.match(yml, /workflow_dispatch:/);
  assert.equal((yml.match(/^    environment: production-activation$/gm) || []).length, 6);
  assert.doesNotMatch(yml, /^environment: production-activation$/m);
  assert.doesNotMatch(yml, /PINNED_SHA/);
  assert.match(yml, /\$EXPECTED_SHA" != "\$GITHUB_SHA"/);
  assert.match(yml, /expected_sha:/);
  assert.match(yml, /confirmation:/);
  assert.match(yml, /reason:/);
  assert.doesNotMatch(yml, /owner_subject:/);
  assert.match(yml, /permissions:\n  contents: read/);
});

test('mutating actions require explicit confirmation and bounded reason', () => {
  const yml = read('.github/workflows/nexus-agent-platform-activation.yml');
  assert.match(yml, /\[ "\$CONFIRMATION" != "ACTIVATE_AGENT_PLATFORM" \]/);
  assert.match(yml, /\$\{#REASON\} -lt 10/);
  assert.match(yml, /\$\{#REASON\} -gt 500/);
  assert.match(yml, /ROLLBACK_SHA/);
  assert.match(yml, /- preflight\n/);
  assert.match(yml, /if: \$\{\{ inputs\.action == 'preflight' \}\}/);
  assert.match(yml, /if: \$\{\{ inputs\.action == 'apply' \}\}/);
  assert.match(yml, /required_reviewers/);
  assert.match(yml, /if: \$\{\{ inputs\.action == 'deploy' \}\}/);
  assert.match(yml, /if: \$\{\{ inputs\.action == 'rollback' \}\}/);
});

test('workflow pins checksums and applies migrations in exact order', () => {
  const yml = read('.github/workflows/nexus-agent-platform-activation.yml');
  for (const n of ['0011','0012','0013','0014']) {
    assert.match(yml, new RegExp(`20261207_${n}_`));
  }
  assert.match(yml, /sha256sum --check --strict/);
  assert.ok((yml.match(/^          [0-9a-f]{64}  /gm) || []).length >= 12);
  assert.match(yml, /Refuse apply unless preflight passes/);
  assert.match(yml, /psql "\$PGURL" -v ON_ERROR_STOP=1 -f supabase\/nexus-migrations\/20261207_activation_preflight.sql/);
  assert.match(yml, /psql "\$PGURL" -v ON_ERROR_STOP=1 -f supabase\/nexus-migrations\/20261207_activation_verify.sql/);
  assert.match(yml, /20261207_0015_nexus_owner_bootstrap_hardening.sql/);
  assert.match(yml, /pg_dump "\$PGURL" --schema-only/);
  assert.doesNotMatch(yml, /SET status='approved'/);
  assert.doesNotMatch(yml, /nexus_owner_agent_decision/);
});

test('deploy verification preserves JWT and rollback reverses safely', () => {
  const yml = read('.github/workflows/nexus-agent-platform-activation.yml');
  assert.match(yml, /f\.verify_jwt !== true/);
  assert.match(yml, /npx --yes supabase@2\.49\.1 functions deploy nexus-chat/);
  const sql = read('supabase/nexus-migrations/20261207_activation_rollback.sql');
  assert.match(sql, /drop trigger if exists audit_events_immutable/);
  assert.doesNotMatch(sql, /delete from nexus\.audit_events|delete from nexus\.task_results|delete from nexus\.messages/i);
  assert.match(sql, /drop function if exists public\.nexus_agent_registry_report\(text\)/);
});
