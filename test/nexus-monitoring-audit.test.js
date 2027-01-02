'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,p),'utf8');
test('owner audit feed is service-role-only, bounded and exposes only sanitized owner-linked details',()=>{
 const sql=read('../supabase/nexus-migrations/20261218_0024_nexus_monitoring_audit_overview.sql');
 assert.match(sql,/create or replace function public\.nexus_owner_audit_feed/);
 assert.match(sql,/t\.requested_by = p_owner_subject/);
 assert.match(sql,/OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_WORKER_HEALTH/);
 assert.match(sql,/EXECUTION_FAILED_DETAILS_REDACTED/);
 assert.match(sql,/create or replace function public\.nexus_finish_task/);
 assert.match(sql,/'failure_code'/);
 assert.match(sql,/revoke all on function public\.nexus_owner_audit_feed\(text, integer\) from public, anon, authenticated/);
 assert.match(sql,/grant execute on function public\.nexus_owner_audit_feed\(text, integer\) to service_role/);
 assert.match(sql,/GLOBAL_SANITIZED_WORKER_HEALTH/);
 assert.match(sql,/CURRENT_OWNER_ONLY/);
 assert.match(sql,/LATEST_DURABLE_AUDIT_TICK_NOT_PROCESS_PROBE/);
 assert.match(sql,/GLOBAL_WORKER_TICKS_ONLY/);
 assert.ok(sql.includes("e.action in ('worker.tick','quant.scheduler.tick','quant.ict_scheduler.tick')"));
 assert.ok(!sql.includes("task.finish','task.deadline_expired"));
 assert.match(sql,/NO_SIGNAL/);
 assert.doesNotMatch(sql,/grant .* to anon|grant .* to authenticated/i);
});
test('rollback is non-destructive and preserves the hardened worker idempotency contract',()=>{
 const rollback=read('../supabase/nexus-migrations/20261218_0024_nexus_monitoring_audit_overview_rollback.sql');
 const smoke=read('../supabase/nexus-migrations/tests/20261218_0024_nexus_monitoring_audit_overview_rollback_smoke.sql');
 assert.match(rollback,/drop function if exists public\.nexus_owner_audit_feed/);
 assert.match(rollback,/drop trigger if exists nexus_audit_events_sanitize_insert/);
 assert.match(rollback,/drop function if exists public\.nexus_redact_audit_json/);
 assert.match(rollback,/Keep the idempotent worker-tick index/);
 assert.match(smoke,/rollback must preserve all existing audit history/);
});
test('audit ledger is append-only and worker invocation writes are idempotent',()=>{
 const sql=read('../supabase/nexus-migrations/20261218_0024_nexus_monitoring_audit_overview.sql');
 const smoke=read('../supabase/nexus-migrations/tests/20261218_0024_nexus_monitoring_audit_overview_smoke.sql');
 assert.match(sql,/before update or delete on nexus\.audit_events/);
 assert.match(sql,/before insert on nexus\.audit_events/);
 assert.ok(smoke.includes("exception when sqlstate '55000' or sqlstate '23514'"));
 assert.match(sql,/nexus_redact_audit_json/);
 assert.ok(sql.includes("tgname in ('audit_events_immutable','nexus_audit_events_no_update_delete')"));
 assert.match(sql,/before truncate on nexus\.audit_events/);
 assert.match(sql,/create unique index if not exists nexus_audit_worker_invocation_uidx/);
 assert.match(sql,/outcome, correlation_id, metadata, created_at/);
 assert.match(sql,/clock_timestamp\(\)[\s\S]*?on conflict \(correlation_id\)/);
 assert.match(sql,/on conflict \(correlation_id\)[\s\S]*?do nothing/);
});
test('PostgreSQL smoke covers owner isolation, reason codes, retry, NO_SIGNAL, RLS and duplicate events',()=>{
 const sql=read('../supabase/nexus-migrations/tests/20261218_0024_nexus_monitoring_audit_overview_smoke.sql');
 for(const marker of ['owner-B','risk_filter_rejected','quant_agent_execution_failed','lease_expired_retry','NO_SIGNAL','audit UPDATE must be rejected','audit DELETE must be rejected','audit TRUNCATE must be rejected','worker invocation audit event was duplicated','forced RLS','api_key','owner audit event must retain task/component/correlation identity','global worker events must identify the component without leaking owner task IDs'])assert.ok(sql.includes(marker),marker);
});
test('NEXUS reads durable audit feed on new chat sessions and exposes read-only audit_history',()=>{
 const source=read('../supabase/functions/nexus-chat/index.ts');
 assert.match(source,/action==="audit_history"/);
 assert.match(source,/nexus_owner_audit_feed/);
 assert.match(source,/SERVER-VERIFIED OWNER-SCOPED AUDIT HISTORY/);
 assert.match(source,/NOT_VERIFIED/);
});
test('Agent Platform overview uses JWT owner scope and no legacy single-owner global guard',()=>{
 const source=read('../supabase/functions/agent-platform-overview/index.ts');
 assert.match(source,/nexus_owner_scoped_platform_overview/);
 assert.match(source,/nexus_owner_audit_feed/);
 assert.doesNotMatch(source,/nexus_agent_platform_overview/);
});
test('dashboard renders worker health, queue states, stage report, failures and stale-data state',()=>{
 const html=read('../public/agent-platform.html'),js=read('../public/agent-platform.js');
 for(const id of ['stat-worker','stat-running','stat-queued','stat-failed','pipeline-rows','failure-reasons'])assert.ok(html.includes(id),id);
 for(const field of ['worker_activity','stage_counts_24h','failure_codes_24h','DATA STALE','recent_events','failure_reason','attempt_count'])assert.ok(js.includes(field),field);
});
test('restart proof preserves owner task retry state and correlated audit history',()=>{
 const seed=read('../supabase/nexus-migrations/tests/20261218_0024_monitoring_restart_seed.sql');
 const verify=read('../supabase/nexus-migrations/tests/20261218_0024_monitoring_restart_verify.sql');
 const rollback=read('../supabase/nexus-migrations/tests/20261218_0024_nexus_monitoring_audit_overview_rollback_smoke.sql');
 assert.match(seed,/monitoring-restart-task/);
 assert.match(verify,/retryable task state did not survive PostgreSQL restart/);
 assert.match(verify,/task retry\/failure audit event did not survive PostgreSQL restart/);
 assert.match(verify,/owner audit feed did not read durable retry task after restart/);
 assert.match(rollback,/rollback must preserve task retry and audit history/);
});
test('monitoring changes do not alter trading safety controls or autonomy gates',()=>{
 const chat=read('../supabase/functions/nexus-chat/index.ts'),sql=read('../supabase/nexus-migrations/20261218_0024_nexus_monitoring_audit_overview.sql');
 assert.match(chat,/paper_trade=false/);assert.match(chat,/execute_trade=false/);assert.match(chat,/withdraw=false/);
 assert.doesNotMatch(sql,/update nexus\.runtime_controls|paper_trade\s*=|execute_trade\s*=|withdraw\s*=/i);
});
