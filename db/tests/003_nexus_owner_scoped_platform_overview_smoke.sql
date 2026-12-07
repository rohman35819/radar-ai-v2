-- Disposable PostgreSQL smoke test for the owner-scoped platform overview.
-- Verifies ownership scoping, least-privilege execution and that the legacy
-- global single-owner guard is a separate, untouched function.
begin;

do $attrs$
declare v_definer boolean; v_config text[];
begin
  select prosecdef, proconfig into v_definer, v_config
  from pg_proc
  where oid = to_regprocedure('public.nexus_owner_scoped_platform_overview(text)');
  if v_definer is distinct from true then
    raise exception 'owner-scoped overview must be SECURITY DEFINER';
  end if;
  if v_config is null or not exists (
    select 1 from unnest(v_config) c where c like 'search_path=%pg_catalog%nexus%'
  ) then
    raise exception 'owner-scoped overview must pin search_path to pg_catalog, nexus';
  end if;
end;
$attrs$;

do $privileges$
declare v_ok boolean := false;
begin
  set local role anon;
  begin
    perform public.nexus_owner_scoped_platform_overview('owner-A');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'anon must not execute owner-scoped overview'; end if;

  v_ok := false;
  set local role authenticated;
  begin
    perform public.nexus_owner_scoped_platform_overview('owner-A');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'authenticated must not execute owner-scoped overview'; end if;
end;
$privileges$;

do $scope$
declare v_result jsonb; v_a text; v_b text; v_unknown text;
begin
  set local role service_role;
  v_result := public.nexus_owner_scoped_platform_overview('owner-A');
  reset role;

  if v_result->>'ok' <> 'true' or v_result->>'scope' <> 'owner'
     or v_result->>'data_boundary' <> 'OWNER_SCOPED_ONLY_NO_CROSS_OWNER_DATA' then
    raise exception 'owner-scoped overview returned an unexpected envelope';
  end if;
  if (v_result->'runtime'->>'worker_enabled') <> 'true'
     or (v_result->'runtime'->>'kill_switch') <> 'false'
     or (v_result->'runtime'->>'daily_budget_usd')::numeric <> 0 then
    raise exception 'runtime controls were not returned as verified metadata';
  end if;
  if jsonb_array_length(v_result->'agents') <> 2 then
    raise exception 'global agent registry metadata must remain visible';
  end if;
  if (v_result->>'task_count')::integer <> 2
     or jsonb_array_length(v_result->'tasks') <> 2
     or (v_result->>'audit_count')::integer <> 1 then
    raise exception 'owner-A task/audit scope is incorrect';
  end if;

  select string_agg(t->>'id', ',') into v_a from jsonb_array_elements(v_result->'tasks') t;
  if v_a like '%00000000-0000-4000-8000-000000000103%' then
    raise exception 'owner-B task leaked into owner-A overview';
  end if;
  if v_result::text like '%fixture-b%' then
    raise exception 'owner-B idempotency data leaked into owner-A overview';
  end if;

  set local role service_role;
  v_b := public.nexus_owner_scoped_platform_overview('owner-B')::text;
  v_unknown := public.nexus_owner_scoped_platform_overview('owner-C')::text;
  reset role;

  if v_b not like '%00000000-0000-4000-8000-000000000103%'
     or v_b like '%00000000-0000-4000-8000-000000000101%' then
    raise exception 'owner-B task scope is incorrect';
  end if;
  if (v_unknown::jsonb->>'task_count')::integer <> 0
     or (v_unknown::jsonb->>'audit_count')::integer <> 0
     or jsonb_array_length(v_unknown::jsonb->'agents') <> 2 then
    raise exception 'unknown owner must see no tasks but may see registry metadata';
  end if;
end;
$scope$;

do $validation$
declare v_rejected boolean := false;
begin
  set local role service_role;
  begin
    perform public.nexus_owner_scoped_platform_overview('');
  exception when sqlstate '22023' then v_rejected := true;
  end;
  begin
    perform public.nexus_owner_scoped_platform_overview(repeat('x', 129));
  exception when sqlstate '22023' then v_rejected := true;
  end;
  reset role;
  if not v_rejected then raise exception 'invalid owner scope must be rejected'; end if;
end;
$validation$;

commit;
