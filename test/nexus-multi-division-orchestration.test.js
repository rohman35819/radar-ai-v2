'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

const root=path.resolve(__dirname,'..');
const migration=fs.readFileSync(path.join(root,'supabase/nexus-migrations/20261206_0009_nexus_multi_division_orchestration.sql'),'utf8');
const smoke=fs.readFileSync(path.join(root,'supabase/nexus-migrations/tests/20261206_0009_nexus_multi_division_orchestration_smoke.sql'),'utf8');
const executionMigration=fs.readFileSync(path.join(root,'supabase/nexus-migrations/20261206_0010_nexus_division_execution.sql'),'utf8');
const chat=fs.readFileSync(path.join(root,'supabase/functions/nexus-chat/index.ts'),'utf8');
const runtime=fs.readFileSync(path.join(root,'supabase/functions/nexus-agent-runtime/index.ts'),'utf8');

test('new divisions are registered as proposals without auto-approving agents or memory',()=>{
 for(const code of ['01','02','03','05','06','07','08']){
  assert.ok(migration.includes(`('${code}',`),`division ${code} is not registered`);
 }
 assert.ok(!migration.includes("('04','Quant Trading Agent'"),'existing approved Quant agent must not be overwritten');
 assert.match(migration,/status='proposed'/);
 assert.ok(migration.includes("'internal','proposed'"),'division charters must remain proposals');
 assert.doesNotMatch(migration,/knowledge\.approve/);
 for(const forbidden of ['"merge_code":true','"deploy":true','"change_permissions":true','"read_secrets":true','"execute_trade":true','"withdraw":true','"activate_paid_service":true']){
  assert.ok(!migration.includes(forbidden),`forbidden capability ${forbidden} was granted`);
 }
 assert.match(migration,/count\(distinct division_code\).*<>7|<>7/);
 assert.match(migration,/on conflict\(division_code,name,version\) do nothing/);
 assert.ok(migration.includes("'02','Intelligence & UI/UX Agent'"),'division 02 must cover Intelligence and UI/UX');
});

test('orchestrator, scoped memory and agent communication RPCs are defined and service-role only',()=>{
 for(const fn of [
  'nexus_orchestration_route','nexus_orchestrate','nexus_orchestration_report',
  'nexus_division_memory_propose','nexus_retrieve_division_memory',
  'nexus_agent_message_send','nexus_agent_messages','nexus_agent_message_ack',
  'nexus_task_forward','nexus_orchestrator_agent_id'
 ]){
  assert.ok(migration.includes(`function public.${fn}(`),`missing RPC ${fn}`);
  assert.ok(migration.includes(`grant execute on function public.${fn}(`)||fn==='nexus_orchestrator_agent_id'
   ||migration.includes(`grant execute on function public.${fn}()`),`missing grant for ${fn}`);
 }
 assert.match(migration,/alter table nexus\.agent_messages enable row level security/);
 assert.match(migration,/alter table nexus\.agent_messages force row level security/);
 assert.match(migration,/revoke all on function .* from public,anon,authenticated/);
});

test('high-risk goals are blocked before enqueue and division memory cannot cross scopes',()=>{
 assert.match(migration,/BLOCKED_OWNER_APPROVAL_REQUIRED/);
 assert.match(migration,/"div-'|\|\|p_division_code/);
 assert.match(migration,/m\.scope_id in \('div-'|\|\|p_division_code,'shared'\)/);
 assert.match(migration,/owner_approval_required/);
 assert.match(smoke,/cross-division memory leaked/);
});

test('NEXUS chat exposes verified orchestration actions behind JWT auth',()=>{
 for(const action of ['orchestration_plan','orchestrate','orchestration_report','division_memory_read','agent_messages','forward_task','task_result','division_health','escalations','escalation_resolve','orchestrate_multi','orchestration_report_by_correlation','routine_schedule']){
  assert.ok(chat.includes(`action==="${action}"`),`missing chat action ${action}`);
 }
 assert.match(chat,/userClient\.auth\.getUser\(\)/);
 assert.match(chat,/registered_divisions/);
 assert.match(chat,/orchestration_mode:"OBSERVE_PROPOSE_ONLY"/);
 assert.match(chat,/BLOCKED_OWNER_APPROVAL_REQUIRED/);
});

test('execution migration persists results, escalations, health, fan-out and safe routines',()=>{
 for(const token of ['nexus.task_results','nexus.escalations','nexus.routine_schedules',
  'nexus_save_task_result','nexus_get_task_result','nexus_escalate','nexus_escalations',
  'nexus_division_health_internal','nexus_memory_stats','nexus_orchestrate_multi',
  'nexus_orchestration_report_by_correlation','nexus_enqueue_routine_health']){
  assert.ok(executionMigration.includes(token),`missing execution component ${token}`);
 }
 assert.match(executionMigration,/enabled boolean not null default false/);
 assert.match(executionMigration,/NO_APPROVED_AGENTS/);
 assert.match(executionMigration,/missing_source_revision/);
 assert.match(executionMigration,/nexus\.runtime_controls/);
 assert.match(executionMigration,/on conflict\(task_id\) do nothing/);
 assert.match(executionMigration,/revoke all on function .* from public,anon,authenticated/);
});

test('worker executes each division and persists structured results before reporting',()=>{
 assert.match(runtime,/executeDivisionTask/);
 assert.match(runtime,/quant_symbol_missing_or_invalid/);
 assert.match(runtime,/quant_timeframe_missing_or_invalid/);
 assert.match(runtime,/nexus_retrieve_division_memory/);
 assert.doesNotMatch(runtime,/parsed\.symbol : "BTCUSDT"/);
 assert.doesNotMatch(runtime,/parsed\.timeframe : "H1"/);
 assert.match(runtime,/nexus_save_task_result/);
 assert.match(runtime,/nexus_escalate/);
 assert.match(runtime,/nexus_agent_message_send/);
 assert.match(runtime,/p_message_type: "result"/);
 assert.ok(!runtime.includes('ROUTED_NOT_IMPLEMENTED'),'legacy handoff-only path must be removed');
 assert.match(runtime,/OBSERVE_PROPOSE_ONLY/);
 assert.match(runtime,/orchestrator_not_available/);
 assert.doesNotMatch(runtime,/console\.(log|error)/);
});
