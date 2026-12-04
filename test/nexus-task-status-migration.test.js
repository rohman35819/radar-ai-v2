'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const sql=fs.readFileSync(require.resolve('../supabase/migrations/20261204_nexus_task_status.sql'),'utf8');
test('NEXUS task status RPC is owner-scoped and service-role-only',()=>{
 assert.match(sql,/t\.requested_by\s*=\s*p_owner_subject/);
 assert.match(sql,/t\.task_type\s*=\s*'quant\.analyze'/);
 assert.match(sql,/REVOKE ALL ON FUNCTION public\.nexus_get_task_status/);
 assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.nexus_get_task_status[^;]*TO service_role/);
 assert.match(sql,/CASE WHEN t\.status\s*=\s*'succeeded' THEN t\.output_ref ELSE NULL END/);
});
