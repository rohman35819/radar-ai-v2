'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../supabase/functions/nexus-scheduled-worker/index.ts'),'utf8');
const config=fs.readFileSync(require.resolve('../supabase/config.toml'),'utf8');
test('scheduled worker authenticates with a private token before scheduling or forwarding',()=>{
 assert.match(source,/x-nexus-worker-token/);
 assert.match(source,/nexus_validate_worker_token/);
 assert.match(source,/valid !== true/);
 assert.match(source,/nexus_enqueue_due_quant_tasks/);
 assert.match(source,/functions\/v1\/nexus-agent-runtime/);
 assert.match(source,/action: "worker_tick"/);
 assert.match(source,/allow_routine: true/);
 assert.match(source,/Bearer " \+ serviceRoleKey/);
 const tokenCheck=source.indexOf('valid !== true');
 const schedulerCall=source.indexOf('nexus_enqueue_due_quant_tasks');
 const workerCall=source.indexOf('functions/v1/nexus-agent-runtime');
 assert.ok(tokenCheck < schedulerCall && schedulerCall < workerCall,
   'token validation must precede scheduler RPC and worker dispatch');
});
test('scheduler failure remains visible while the existing worker queue is still drained',()=>{
 assert.match(source,/quant_scheduler_unavailable/);
 assert.match(source,/schedulerFailed = true/);
 assert.match(source,/scheduler transport failure must not strand tasks/);
 assert.match(source,/worker_status: upstream\.status/);
 assert.match(source,/x-nexus-quant-scheduler-status/);
 assert.match(source,/x-nexus-quant-scheduler-enqueued/);
});
test('scheduled worker does not accept arbitrary client actions and keeps custom auth explicit',()=>{
 assert.doesNotMatch(source,/await req\.json\(\)/);
 assert.match(config,/\[functions\.nexus-scheduled-worker\]\s*verify_jwt\s*=\s*false/);
});
