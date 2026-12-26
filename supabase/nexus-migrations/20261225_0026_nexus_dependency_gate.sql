-- Additive NEXUS dependency gate. Disposable CI only; never apply to
-- production without explicit BOS approval.
--
-- Closes two gaps on the canonical nexus queue:
--   1. nexus.task_dependencies was stored but never enforced at claim time.
--   2. Dependency cycles (length > 1) were possible because 0001 only checks
--      task_id <> depends_on_task_id.
--
-- Redefines public.nexus_claim_task(text,integer) from canonical 20261204_0008
-- adding only the dependency satisfaction predicate + cycle-free trigger.
begin;

create or replace function nexus.prevent_dependency_cycles()
returns trigger language plpgsql
set search_path = pg_catalog, nexus as $$
begin
  if exists (
    with recursive dependency_path(task_id) as (
      select new.depends_on_task_id
      union
      select d.depends_on_task_id from nexus.task_dependencies d
      join dependency_path p on d.task_id = p.task_id
    )
    select 1 from dependency_path where task_id = new.task_id
  ) then
    raise exception 'task dependency cycle rejected' using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists task_dependencies_no_cycle on nexus.task_dependencies;
create trigger task_dependencies_no_cycle
  before insert or update on nexus.task_dependencies
  for each row execute function nexus.prevent_dependency_cycles();

create or replace function public.nexus_claim_task(p_worker text,p_lease_seconds integer default 90)
returns setof nexus.tasks language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype; v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer)
    else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,
    'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
 end loop;
 update nexus.tasks set status='dead_letter',output_ref='task_deadline_expired',lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status='queued' and deadline_at is not null and deadline_at<=clock_timestamp();
 get diagnostics v_active = row_count;
 if v_active>0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.deadline_expired','task',null,'failure',gen_random_uuid()::text,
   jsonb_build_object('count',v_active));
 end if;
 select count(*) into v_active from nexus.tasks
  where status in ('claimed','running') and lease_expires_at>clock_timestamp();
 if v_active>=v_controls.max_concurrency then return; end if;
 with picked as (
  select t.id from nexus.tasks t
   where t.status='queued' and t.available_at<=clock_timestamp()
    and t.attempt_count<t.max_attempts and (t.deadline_at is null or t.deadline_at>clock_timestamp())
    and not exists (
      select 1 from nexus.task_dependencies d
      join nexus.tasks dep on dep.id=d.depends_on_task_id
      where d.task_id=t.id and dep.status<>'succeeded'
    )
    and (
     (v_controls.autonomy_stage=0 and t.task_type='system.healthcheck' and t.autonomy_stage='observe')
     or (v_controls.autonomy_stage=1 and (
      (t.task_type in ('system.healthcheck','knowledge.ingest') and t.autonomy_stage in ('observe','propose'))
      or (t.task_type='quant.analyze' and t.autonomy_stage='propose' and exists(
       select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved' and a.division_code='04'
        and a.capability_manifest->>'read_public_market'='true' and a.capability_manifest->>'run_quant_engine'='true'
        and a.capability_manifest->>'execute_trade'='false' and a.capability_manifest->>'withdraw'='false'
      ))
     ))
    )
   order by t.priority desc,t.available_at,t.created_at for update skip locked limit 1
 ), claimed as (
  update nexus.tasks t
     set status='claimed',lease_owner=left(p_worker,128),
         lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
         fencing_token=t.fencing_token+1,attempt_count=t.attempt_count+1,updated_at=clock_timestamp()
    from picked where t.id=picked.id
  returning t.*
 ), audited as (
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'worker',left(p_worker,128),'task.claim','task',c.id::text,'success',gen_random_uuid()::text,
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,
    'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end $function$;

revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

comment on function public.nexus_claim_task(text,integer) is
 'Canonical Edge worker claim with runtime controls, dependency satisfaction, one concurrency, bounded lease, fencing, expiry recovery, retry and audit.';
commit;
