'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../supabase/nexus-migrations/20261128_0006_nexus_sql_worker_tick.sql'),'utf8');
const scheduler=fs.readFileSync(require.resolve('../supabase/nexus-migrations/20261204_0007_nexus_worker_lifecycle_edge_scheduler.sql'),'utf8');
test('legacy SQL worker function remains proposal-only but is not scheduled',()=>{
 assert.match(source,/nexus_claim_task\('nexus-sql-cron',60\)/);
 assert.match(source,/v_task\.task_type='system\.healthcheck'/);
 assert.match(source,/v_task\.task_type='knowledge\.ingest'/);
 assert.match(source,/nexus_ingest_knowledge/);
 assert.match(source,/nexus_finish_task/);
 assert.doesNotMatch(source,/nexus_approve_knowledge|knowledge\.approve/);
 assert.doesNotMatch(source,/cron\.schedule/);
});
test('the Edge worker is the sole canonical cron path and retires any legacy SQL job',()=>{
 assert.match(scheduler,/nexus-edge-worker-tick/);
 assert.match(scheduler,/cron\.schedule/);
 assert.match(scheduler,/cron\.unschedule/);
 assert.match(scheduler,/nexus-sql-worker-tick/);
 assert.match(scheduler,/nexus_worker_token/);
 assert.match(scheduler,/nexus_project_url/);
});
