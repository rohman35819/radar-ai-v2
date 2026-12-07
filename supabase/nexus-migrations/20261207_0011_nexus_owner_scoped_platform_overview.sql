-- Owner-scoped Agent Platform overview for NEXUS sessions.
-- Additive only: the global single-owner guard in
-- 20261203_0001_agent_platform_overview.sql is deliberately left untouched.
--
-- Why: the legacy overview requires exactly one distinct owner in
-- nexus.conversations. Multiple anonymous sessions legitimately create more
-- than one owner, so that guard returns SQLSTATE 42501 even though the private
-- registry is readable. This function returns only metadata that is safe to
-- share (agent registry identity/status and singleton runtime controls) and
-- task/audit data restricted to the calling owner. It never reads conversation
-- content, memory, credentials or another owner's tasks.
--
-- Authorization boundary: the function is service_role-only. The calling Edge
-- Function binds p_owner_subject to the JWT-verified user id from auth.getUser().
-- No caller-supplied owner id is accepted by the browser API.
begin;

create or replace function public.nexus_owner_scoped_platform_overview(p_owner_subject text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, nexus
as $fn$
declare
  v_runtime jsonb;
  v_agents jsonb;
  v_tasks jsonb;
  v_task_count bigint;
  v_audit_count bigint;
begin
  if p_owner_subject is null
     or char_length(p_owner_subject) not between 1 and 128
     or p_owner_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' then
    raise exception 'invalid owner scope' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'worker_enabled', worker_enabled,
    'paused', paused,
    'kill_switch', kill_switch,
    'autonomy_stage', autonomy_stage,
    'max_concurrency', max_concurrency,
    'daily_budget_usd', daily_budget_usd
  ) into v_runtime from nexus.runtime_controls where id = true;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'division_code', division_code,
    'name', name,
    'version', version,
    'status', status,
    'created_at', created_at,
    'updated_at', updated_at
  ) order by division_code, name), '[]'::jsonb) into v_agents from nexus.agents;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id,
    'agent_id', t.assigned_agent_id,
    'type', t.task_type,
    'status', t.status,
    'priority', t.priority,
    'autonomy_stage', t.autonomy_stage,
    'attempt_count', t.attempt_count,
    'created_at', t.created_at,
    'updated_at', t.updated_at
  ) order by t.created_at desc), '[]'::jsonb), count(*)
  into v_tasks, v_task_count
  from (
    select * from nexus.tasks
    where requested_by = p_owner_subject
    order by created_at desc
    limit 100
  ) t;

  select count(*) into v_audit_count
  from nexus.audit_events
  where actor_id = p_owner_subject;

  return jsonb_build_object(
    'ok', true,
    'source', 'nexus',
    'scope', 'owner',
    'generated_at', now(),
    'runtime', coalesce(v_runtime, '{}'::jsonb),
    'agents', v_agents,
    'tasks', v_tasks,
    'task_count', v_task_count,
    'audit_count', v_audit_count,
    'data_boundary', 'OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA'
  );
end;
$fn$;

revoke all on function public.nexus_owner_scoped_platform_overview(text) from public, anon, authenticated;
grant execute on function public.nexus_owner_scoped_platform_overview(text) to service_role;

commit;
