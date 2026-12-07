'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('skill registry seeds one bounded descriptor per division without granting authority', () => {
  const sql = read('supabase/nexus-migrations/20261207_0013_nexus_skill_registry.sql');
  for (const code of ['01', '02', '03', '04', '05', '06', '07', '08']) {
    assert.match(sql, new RegExp(`division-${code}:`));
  }
  assert.equal((sql.match(/'approved',/g) || []).length, 8);
  assert.match(sql, /permission_profile_id/);
  assert.doesNotMatch(sql, /insert into nexus\.agents|update nexus\.agents|status='approved'/);
  assert.match(sql, /grant execute on function public\.nexus_skill_catalog\(text\) to service_role/);
  assert.doesNotMatch(sql, /grant .* to (public|anon|authenticated)/);
});

test('skill catalog RPC is service-role-only and bounded', () => {
  const sql = read('supabase/nexus-migrations/20261207_0013_nexus_skill_registry.sql');
  assert.match(sql, /security definer set search_path = pg_catalog, nexus/);
  assert.match(sql, /s\.name ~ '\^division-0\[1-8\]:\[a-z0-9-\]\+\$'/);
  assert.match(sql, /char_length\(p_owner_subject\) not between 1 and 128/);
  assert.match(sql, /revoke all on function public\.nexus_skill_catalog\(text\) from public,anon,authenticated/);
});

test('NEXUS chat exposes skill catalog and states descriptors grant no authority', () => {
  const source = read('supabase/functions/nexus-chat/index.ts');
  assert.match(source, /if\(action==="skill_catalog"\)/);
  assert.match(source, /db\.rpc\("nexus_skill_catalog",\{p_owner_subject:owner\}\)/);
  assert.match(source, /skill_catalog lists the approved read-only skill descriptors/);
  assert.match(source, /A skill descriptor grants no authority/);
});
