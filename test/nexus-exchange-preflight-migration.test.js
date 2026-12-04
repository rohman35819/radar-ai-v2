'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const sql=fs.readFileSync(require.resolve('../supabase/migrations/20261204_nexus_exchange_preflight_status.sql'),'utf8');
test('Exchange preflight status RPC is owner-scoped and service-role-only',()=>{
 assert.match(sql,/nexus_get_exchange_preflight_status/);
 assert.match(sql,/t\.requested_by = p_owner_subject/);
 assert.match(sql,/t\.task_type = 'system\.healthcheck'/);
 assert.ok(sql.includes('%"kind":"exchange_preflight"%'));
 assert.match(sql,/CASE WHEN t\.status = 'succeeded' THEN t\.output_ref ELSE NULL END/);
 assert.match(sql,/REVOKE ALL ON FUNCTION/);
 assert.match(sql,/GRANT EXECUTE ON FUNCTION[\s\S]*TO service_role/);
 assert.match(sql,/FROM PUBLIC, anon, authenticated/);
});
