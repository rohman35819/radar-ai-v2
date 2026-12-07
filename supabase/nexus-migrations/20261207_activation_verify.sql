-- Read-only verification used by the owner-dispatched activation workflow.
-- Fails closed if the expected post-activation state is not present.
do $functions$
declare v_missing text[];
begin
  select array_agg(expected) into v_missing
  from (values
    ('nexus_owner_scoped_platform_overview'),
    ('nexus_record_task_evaluation'),
    ('nexus_task_evaluations'),
    ('nexus_evaluation_report_by_correlation'),
    ('nexus_skill_catalog'),
    ('nexus_bootstrap_owner_subject'),
    ('nexus_owner_agent_decision'),
    ('nexus_agent_registry_report')
  ) as t(expected)
  where not exists (select 1 from pg_proc p where p.proname = t.expected);
  if v_missing is not null then
    raise exception 'missing NEXUS functions: %', array_to_string(v_missing, ',');
  end if;
end;
$functions$;

do $state$
declare v_agents int; v_approved int; v_skills int; v_owners int; v_grants int;
begin
  select count(*) into v_agents from nexus.agents where division_code ~ '^0[1-8]$';
  select count(*) into v_approved from nexus.agents where status = 'approved';
  select count(*) into v_skills from nexus.skills where name ~ '^division-0[1-8]:' and status = 'approved';
  select count(*) into v_owners from nexus.owner_subject_registry;
  select count(*) into v_grants
  from information_schema.role_table_grants
  where table_schema='nexus'
    and table_name in ('agents','skills','tasks','audit_events','owner_subject_registry')
    and grantee in ('anon','authenticated','PUBLIC');

  if v_agents <> 8 then raise exception 'expected 8 registered divisions, got %', v_agents; end if;
  if v_approved <> 1 then raise exception 'only Division 04 may be approved before owner decisions, got %', v_approved; end if;
  if v_skills <> 8 then raise exception 'expected 8 approved skill descriptors, got %', v_skills; end if;
  if v_owners <> 0 then raise exception 'owner registry must start empty (fail-closed), got %', v_owners; end if;
  if v_grants <> 0 then raise exception 'browser roles must not have direct nexus table grants'; end if;
end;
$state$;

do $controls$
declare v_budget numeric; v_concurrency int; v_trigger boolean;
begin
  select daily_budget_usd, max_concurrency into v_budget, v_concurrency
  from nexus.runtime_controls where id = true;
  if v_budget is distinct from 0 or v_concurrency is distinct from 1 then
    raise exception 'runtime controls changed unexpectedly';
  end if;
  select exists(
    select 1 from pg_trigger
    where tgrelid = 'nexus.audit_events'::regclass
      and tgname = 'audit_events_immutable' and not tgisinternal
  ) into v_trigger;
  if not v_trigger then raise exception 'append-only audit trigger missing'; end if;
end;
$controls$;

select
  (select count(*) from nexus.agents where division_code ~ '^0[1-8]$') as divisions,
  (select count(*) from nexus.agents where status='approved') as approved_before_owner_decisions,
  (select count(*) from nexus.skills where name ~ '^division-0[1-8]:' and status='approved') as skills,
  (select count(*) from nexus.owner_subject_registry) as registered_owners,
  'VERIFIED_NOT_LIVE' as status;
