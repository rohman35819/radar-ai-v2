'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

const root=path.resolve(__dirname,'..');
const migration=fs.readFileSync(path.join(root,'supabase/nexus-migrations/20261206_0009_nexus_multi_division_orchestration.sql'),'utf8');
const smoke=fs.readFileSync(path.join(root,'supabase/nexus-migrations/tests/20261206_0009_nexus_multi_division_orchestration_smoke.sql'),'utf8');
const chat=fs.readFileSync(path.join(root,'supabase/functions/nexus-chat/index.ts'),'utf8');
const runtime=fs.readFileSync(path.join(root,'supabase/functions/nexus-agent-runtime/index.ts'),'utf8');

test('all eight divisions are registered with observation/propose-only capabilities',()=>{
 for(const code of ['01','02','03','04','05','06','07','08']){
  assert.ok(migration.includes(`('${code}',`),`division ${code} is not registered`);
 }
 for(const forbidden of ['"merge_code":true','"deploy":true','"change_permissions":true','"read_secrets":true','"execute_trade":true','"withdraw":true','"activate_paid_service":true']){
  assert.ok(!migration.includes(forbidden),`forbidden capability ${forbidden} was granted`);
 }
 assert.match(migration,/count\(distinct division_code\).*<>8|<>8/);
 assert.match(migration,/nexus\.agents\.status<>'retired'/);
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
 for(const action of ['orchestration_plan','orchestrate','orchestration_report','division_memory_read','agent_messages','forward_task']){
  assert.ok(chat.includes(`action==="${action}"`),`missing chat action ${action}`);
 }
 assert.match(chat,/userClient\.auth\.getUser\(\)/);
 assert.match(chat,/registered_divisions/);
 assert.match(chat,/orchestration_mode:"OBSERVE_PROPOSE_ONLY"/);
 assert.match(chat,/BLOCKED_OWNER_APPROVAL_REQUIRED/);
});

test('worker delivers handoff results as proposal-only, never as completed implementation',()=>{
 assert.match(runtime,/nexus_agent_message_send/);
 assert.match(runtime,/p_message_type: "result"/);
 assert.match(runtime,/ROUTED_NOT_IMPLEMENTED/);
 assert.match(runtime,/OBSERVE_PROPOSE_ONLY/);
 assert.match(runtime,/orchestrator_not_available/);
 assert.doesNotMatch(runtime,/console\.(log|error)/);
});
