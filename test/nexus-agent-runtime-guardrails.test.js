'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../supabase/functions/nexus-agent-runtime/index.ts'),'utf8');
test('NEXUS worker cannot approve knowledge or execute unknown task types',()=>{
 assert.match(source,/PAPER_WORKER_ENABLED\s*=\s*Deno\.env\.get\("NEXUS_PAPER_WORKER_ENABLED"\)\s*===\s*"true"/);
 assert.match(source,/p_allow_paper:\s*PAPER_WORKER_ENABLED/);
 assert.match(source,/ALLOWED_WORKER_TASKS\s*=\s*new Set\(\[/);
 for(const taskType of ['"system.healthcheck"','"knowledge.ingest"','"quant.analyze"','"division.audit"','"division.research"','"orchestration.handoff"']){
  assert.ok(source.includes(taskType),`missing allowlisted task type ${taskType}`);
 }
 assert.match(source,/isAllowedWorkerTask\s*=\s*\(taskType: string\)\s*=>[\s\S]*PAPER_WORKER_ENABLED && \(taskType === "paper\.cycle" \|\| taskType === "paper\.monitor"\)/);
 assert.match(source,/if\s*\(!PAPER_WORKER_ENABLED\s*\|\|\s*!task\.assigned_agent_id\)/);
 assert.match(source,/if\s*\(!ALLOWED_WORKER_TASKS\.has\(taskType\)\)\s*return response\(\{ error: "task_type_not_allowed" \}, 400\)/);
 assert.doesNotMatch(source,/nexus_commit_paper_cycle/);
 assert.match(source,/nexus_paper_mvp_open_plan_with_fill/);
 assert.match(source,/nexus_paper_mvp_monitor_cycle/);
 assert.match(source,/nexus_paper_mvp_open_plans/);
 const paperMarketSource=source.slice(source.indexOf('async function fetchPaperJson'),source.indexOf('async function mapBounded'));
 assert.match(paperMarketSource,/resolveFuturesSource/);
 assert.match(paperMarketSource,/futuresUrl\(source/);
 assert.doesNotMatch(paperMarketSource,/https:\/\/fapi\.binance\.com/);
 assert.match(source,/paperEnqueueDecisionId\s*=\s*ictDecision\?\.decision_status\s*===\s*"ACCEPTED"/);
 assert.doesNotMatch(source,/paperEnqueueReady|nexus_enqueue_paper_cycle_from_quant/);
 assert.match(source,/if\s*\(succeeded\s*&&\s*task\.task_type\s*===\s*"quant\.analyze"\s*&&\s*paperEnqueueDecisionId\)/);
 assert.match(source,/nexus_enqueue_paper_proposal/);
 assert.match(source,/schema_version !== "paper-proposal\.v1"/);
 assert.match(source,/task\.task_type === "paper\.monitor"/);
 assert.doesNotMatch(source,/nexus_(?:record_paper_intent|record_paper_fill|save_paper_state)/);
 assert.match(source,/quant_agent_not_assigned/);
 assert.match(source,/nexus-quant-agent/);
 assert.doesNotMatch(source,/nexus_approve_knowledge|knowledge\.approve|action\s*===\s*"approve"/);
 assert.match(source,/task_type_not_allowed/);
 assert.match(source,/approval:\s*"proposed"/);
});
test('agent runtime remains service-role authenticated and does not expose credentials',()=>{
 assert.match(source,/SUPABASE_SERVICE_ROLE_KEY/);
 assert.match(source,/bearer\s*!==\s*"Bearer " \+ service/);
 assert.doesNotMatch(source,/console\.(log|error).*service/);
});
test('worker runtime uses fenced start, heartbeat and finish before acknowledging a task',()=>{
 assert.match(source,/nexus_start_task/);
 assert.match(source,/nexus_heartbeat_task/);
 assert.match(source,/nexus_finish_task/);
 assert.match(source,/nexus_record_worker_tick/);
});
