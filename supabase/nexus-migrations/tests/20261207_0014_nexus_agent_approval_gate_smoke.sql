-- Disposable smoke test for owner-subject registration and agent approval.
-- All service-role assertions go through the governed RPCs; direct table
-- queries are only used by the test superuser to set up fixtures.
begin;

do $privileges$
declare v_ok boolean := false;
begin
  set local role anon;
  begin
    perform public.nexus_agent_registry_report('owner-A');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'anon must not read the governed registry'; end if;

  v_ok := false;
  set local role authenticated;
  begin
    perform public.nexus_owner_agent_decision('owner-A', gen_random_uuid(), 'approve', 'test reason', '1.0.0');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'authenticated must not decide agent status'; end if;
end;
$privileges$;

do $closed$
declare v_boot boolean; v_denied boolean := false; v_second boolean;
begin
  set local role service_role;
  begin
    perform public.nexus_owner_agent_decision('owner-A', gen_random_uuid(), 'approve', 'before bootstrap', '1.0.0');
  exception when sqlstate '42501' then v_denied := true;
  end;
  if not v_denied then raise exception 'gate must be closed before owner registration'; end if;

  v_boot := public.nexus_bootstrap_owner_subject('owner-A', 'anonymous_jwt', 'BOS primary NEXUS session');
  v_second := public.nexus_bootstrap_owner_subject('owner-B', 'anonymous_jwt', 'second anonymous session');
  reset role;
  if v_boot is distinct from true or v_second is distinct from false then
    raise exception 'owner bootstrap must succeed exactly once';
  end if;
end;
$closed$;

do $registry$
declare v_report jsonb; v_denied boolean := false; v_06 uuid; v_07 uuid; v_applied boolean;
begin
  set local role service_role;
  v_report := public.nexus_agent_registry_report('owner-A');
  begin
    perform public.nexus_agent_registry_report('owner-B');
  exception when sqlstate '42501' then v_denied := true;
  end;
  reset role;

  if not v_denied then raise exception 'second anonymous owner must be denied'; end if;
  if (v_report->>'status') <> 'GOVERNED' or (v_report->>'owner_assurance_level') <> 'anonymous_jwt' then
    raise exception 'registry report must declare honest assurance level';
  end if;
  if jsonb_array_length(v_report->'agents') <> 8 then
    raise exception 'all eight divisions must appear in the governed registry';
  end if;
  select (a->>'id')::uuid into v_06 from jsonb_array_elements(v_report->'agents') a
   where a->>'division_code'='06' and a->>'status'='proposed';
  select (a->>'id')::uuid into v_07 from jsonb_array_elements(v_report->'agents') a
   where a->>'division_code'='07' and a->>'status'='proposed';
  if v_06 is null or v_07 is null then raise exception 'Divisi 06/07 must be registered as proposed'; end if;

  set local role service_role;
  v_applied := public.nexus_owner_agent_decision('owner-A', v_06, 'approve',
    'Divisi 06 lolos registry/queue/orchestration smoke dan seluruh exact-head test', '1.0.0');
  if not public.nexus_owner_agent_decision('owner-A', v_07, 'approve',
    'Divisi 07 lolos provenance memory dan scoped retrieval smoke', '1.0.0') then
    raise exception 'Division 07 approval decision was not applied';
  end if;
  reset role;
  if not v_applied then raise exception 'Division 06 approval decision was not applied'; end if;
end;
$registry$;

do $transitions$
declare v_report jsonb; v_06 uuid; v_disabled boolean; v_repeat boolean; v_bad_version boolean; v_reject uuid;
begin
  set local role service_role;
  v_report := public.nexus_agent_registry_report('owner-A');
  reset role;
  select (a->>'id')::uuid into v_06 from jsonb_array_elements(v_report->'agents') a
   where a->>'division_code'='06' and a->>'status'='approved';
  select (a->>'id')::uuid into v_reject from jsonb_array_elements(v_report->'agents') a
   where a->>'division_code'='01' and a->>'status'='proposed';
  if v_06 is null or v_reject is null then raise exception 'test fixtures missing'; end if;

  set local role service_role;
  v_repeat := public.nexus_owner_agent_decision('owner-A', v_06, 'approve', 'repeat request', '1.0.0');
  v_bad_version := public.nexus_owner_agent_decision('owner-A', v_06, 'disable', 'stale manifest', '9.9.9');
  v_disabled := public.nexus_owner_agent_decision('owner-A', v_06, 'disable', 'temporary suspension after review', '1.0.0');
  if not public.nexus_owner_agent_decision('owner-A', v_reject, 'reject', 'evidence incomplete', '1.0.0') then
    raise exception 'reject decision was not applied';
  end if;
  reset role;
  if v_repeat is distinct from false or v_bad_version is distinct from false then
    raise exception 'repeat and stale-version decisions must be no-ops';
  end if;
  if v_disabled is distinct from true then raise exception 'disable transition failed'; end if;
end;
$transitions$;

do $negative$
declare v_rejected boolean := false; v_forbidden uuid; v_immutable boolean := false;
begin
  set local role service_role;
  begin
    perform public.nexus_owner_agent_decision('owner-A', gen_random_uuid(), 'approve', 'x', '1.0.0');
  exception when sqlstate '22023' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'too-short reason must be rejected'; end if;
  reset role;

  insert into nexus.agents
    (id, division_code, name, version, status, capability_manifest, permission_profile_id, prompt_revision)
  values
    ('00000000-0000-4000-8000-000000000901', '01', 'Forbidden Capability Test Agent', '1.0.0', 'proposed',
     '{"merge_code":true,"allowed_tasks":["division.audit"]}'::jsonb, 'test', 'test')
  on conflict (id) do nothing;
  select id into v_forbidden from nexus.agents where id='00000000-0000-4000-8000-000000000901';

  set local role service_role;
  v_rejected := false;
  begin
    perform public.nexus_owner_agent_decision('owner-A', v_forbidden, 'approve', 'forbidden capability must fail', '1.0.0');
  exception when sqlstate '23514' then v_rejected := true;
  end;
  reset role;
  if not v_rejected then raise exception 'forbidden capability must block approval'; end if;

  begin
    update nexus.audit_events set outcome='failure' where id=(select id from nexus.audit_events order by created_at limit 1);
  exception when sqlstate '23514' then v_immutable := true;
  end;
  if not v_immutable then raise exception 'audit events must be append-only'; end if;
end;
$negative$;

commit;
