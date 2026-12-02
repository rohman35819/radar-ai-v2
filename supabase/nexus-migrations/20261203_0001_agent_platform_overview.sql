-- Read-only BOS-scoped Agent Platform overview. Fail closed if multiple owners exist.
create or replace function public.nexus_agent_platform_overview(p_owner_subject text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, nexus
as $$
declare v_owner_count bigint; v_owner text; v_runtime jsonb; v_agents jsonb; v_tasks jsonb; v_events jsonb;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'forbidden' using errcode='42501'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select jsonb_build_object('worker_enabled',worker_enabled,'paused',paused,'kill_switch',kill_switch,'autonomy_stage',autonomy_stage,'max_concurrency',max_concurrency,'daily_budget_usd',daily_budget_usd) into v_runtime from nexus.runtime_controls where id=true;
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'division_code',division_code,'name',name,'version',version,'status',status,'created_at',created_at,'updated_at',updated_at) order by division_code,name),'[]'::jsonb) into v_agents from nexus.agents;
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'agent_id',t.assigned_agent_id,'type',t.task_type,'status',t.status,'priority',t.priority,'autonomy_stage',t.autonomy_stage,'attempt_count',t.attempt_count,'created_at',t.created_at,'updated_at',t.updated_at) order by t.created_at desc),'[]'::jsonb) into v_tasks from (select * from nexus.tasks order by created_at desc limit 100) t;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'action',e.action,'entity_type',e.entity_type,'outcome',e.outcome,'created_at',e.created_at) order by e.created_at desc),'[]'::jsonb) into v_events from (select * from nexus.audit_events order by created_at desc limit 50) e;
 return jsonb_build_object('ok',true,'source','nexus','generated_at',now(),'runtime',coalesce(v_runtime,'{}'::jsonb),'agents',v_agents,'tasks',v_tasks,'events',v_events);
end; $$;
revoke all on function public.nexus_agent_platform_overview(text) from public,anon,authenticated;
grant execute on function public.nexus_agent_platform_overview(text) to service_role;