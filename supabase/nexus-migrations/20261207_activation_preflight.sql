-- Read-only preflight for a production database that has NOT yet been activated.
-- Accepts the verified initial state (Division 04 approved only) and fails if
-- activation functions already exist, preventing a double apply.
do $already$
begin
  if exists (
    select 1 from pg_proc where proname in (
      'nexus_owner_scoped_platform_overview','nexus_record_task_evaluation',
      'nexus_task_evaluations','nexus_evaluation_report_by_correlation',
      'nexus_skill_catalog','nexus_bootstrap_owner_subject',
      'nexus_owner_agent_decision','nexus_agent_registry_report'
    )
  ) then
    raise exception 'Agent Platform activation is already applied; refusing double apply';
  end if;
  if to_regclass('nexus.owner_subject_registry') is not null
     or to_regclass('nexus.owner_bootstrap_grant') is not null then
    raise exception 'activation tables already exist; refusing double apply';
  end if;
end;
$already$;

do $initial_state$
declare v_agents int; v_divisions int; v_approved int; v_forbidden int;
begin
  select count(*) into v_agents from nexus.agents;
  select count(distinct division_code) into v_divisions
  from nexus.agents where division_code ~ '^0[1-8]$';
  select count(*) into v_approved from nexus.agents where status='approved';
  select count(*) into v_forbidden
  from nexus.agents
  where capability_manifest->>'execute_trade'='true'
     or capability_manifest->>'withdraw'='true'
     or capability_manifest->>'merge_code'='true'
     or capability_manifest->>'deploy'='true'
     or capability_manifest->>'change_permissions'='true'
     or capability_manifest->>'read_secrets'='true'
     or capability_manifest->>'activate_paid_service'='true';

  if v_agents < 1 or v_divisions < 1 or v_divisions > 8 then
    raise exception 'unexpected agent registry cardinality: % agents / % divisions', v_agents, v_divisions;
  end if;
  if v_approved <> 1 or not exists (
    select 1 from nexus.agents where division_code='04' and status='approved'
  ) then
    raise exception 'valid initial state requires exactly one approved agent: Division 04';
  end if;
  if v_forbidden <> 0 then
    raise exception 'a registered agent has a forbidden capability';
  end if;
end;
$initial_state$;

do $controls$
declare v_budget numeric; v_concurrency int;
begin
  select daily_budget_usd, max_concurrency into v_budget, v_concurrency
  from nexus.runtime_controls where id = true;
  if v_budget is distinct from 0 or v_concurrency is distinct from 1 then
    raise exception 'runtime controls must remain Rp0 with concurrency 1';
  end if;
end;
$controls$;

select
  (select count(*) from nexus.agents) as agents,
  (select count(*) from nexus.agents where status='approved') as approved_initial,
  (select daily_budget_usd from nexus.runtime_controls where id=true) as budget_usd,
  (select max_concurrency from nexus.runtime_controls where id=true) as max_concurrency,
  'PREFLIGHT_OK_NOT_ACTIVATED' as status;
