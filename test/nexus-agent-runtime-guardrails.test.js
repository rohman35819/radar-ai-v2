'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../supabase/functions/nexus-agent-runtime/index.ts'),'utf8');
test('NEXUS worker cannot approve knowledge or execute unknown task types',()=>{
 assert.match(source,/ALLOWED_WORKER_TASKS\s*=\s*new Set\(\["system\.healthcheck",\s*"knowledge\.ingest",\s*"quant\.analyze"\]\)/);
 assert.match(source,/quant_agent_not_assigned/);
 assert.match(source,/nexus-quant-agent/);
 assert.doesNotMatch(source,/nexus_approve_knowledge|knowledge\.approve|action\s*===\s*"approve"/);
 assert.match(source,/task_type_not_allowed/);
 assert.match(source,/approval:\s*"proposed"/);
});
test('agent runtime remains service-role authenticated and does not expose credentials',()=>{
 assert.match(source,/SUPABASE_SERVICE_ROLE_KEY/);
 assert.match(source,/bearer\s*!==\s*"Bearer "\s*\+\s*service/);
 assert.doesNotMatch(source,/console\.(log|error).*service/);
});
test('worker runtime uses fenced start, heartbeat and finish before acknowledging a task',()=>{
 assert.match(source,/nexus_start_task/);
 assert.match(source,/nexus_heartbeat_task/);
 assert.match(source,/nexus_finish_task/);
 assert.match(source,/nexus_record_worker_tick/);
});
