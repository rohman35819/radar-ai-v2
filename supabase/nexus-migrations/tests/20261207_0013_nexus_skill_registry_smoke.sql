-- Disposable smoke test for the read-only Skill Registry descriptor layer.
begin;

do $grant$
declare v_ok boolean := false;
begin
  select exists(
    select 1 from information_schema.routine_privileges
    where routine_schema='public' and routine_name='nexus_skill_catalog'
      and grantee='service_role' and privilege_type='EXECUTE'
  ) into v_ok;
  if not v_ok then raise exception 'service_role must be able to read the skill catalog'; end if;
  v_ok := exists(
    select 1 from information_schema.routine_privileges
    where routine_schema='public' and routine_name='nexus_skill_catalog'
      and grantee in ('anon','authenticated','PUBLIC') and privilege_type='EXECUTE'
  );
  if v_ok then raise exception 'browser roles must not execute the skill catalog RPC'; end if;
end;
$grant$;

do $privileges$
declare v_ok boolean := false;
begin
  set local role anon;
  begin
    perform public.nexus_skill_catalog('owner-A');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'anon must not execute skill catalog'; end if;

  v_ok := false;
  set local role authenticated;
  begin
    perform public.nexus_skill_catalog('owner-A');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'authenticated must not execute skill catalog'; end if;
end;
$privileges$;

do $catalog$
declare v_catalog jsonb; v_divisions text; v_invalid boolean := false;
begin
  set local role service_role;
  v_catalog := public.nexus_skill_catalog('owner-A');
  begin
    perform public.nexus_skill_catalog('');
  exception when sqlstate '22023' then v_invalid := true;
  end;
  reset role;

  if jsonb_array_length(v_catalog) <> 8 then
    raise exception 'exactly eight division skill descriptors are expected';
  end if;
  select string_agg(distinct s->>'division_code', ',' order by s->>'division_code')
  into v_divisions from jsonb_array_elements(v_catalog) s;
  if v_divisions <> '01,02,03,04,05,06,07,08' then
    raise exception 'skill catalog must cover all eight divisions';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_catalog) s
    where s->>'status' <> 'approved'
       or s->>'permission_profile_id' is null
       or length(s->>'description') < 20
       or length(s->>'description') > 1000
  ) then
    raise exception 'skill descriptors must be bounded, approved and profile-linked';
  end if;
  if not v_invalid then raise exception 'invalid owner scope must be rejected'; end if;
end;
$catalog$;

do $no_new_privileges$
declare v_leaked boolean := false;
begin
  select exists(
    select 1 from information_schema.role_table_grants
    where table_schema='nexus' and table_name='skills'
      and grantee in ('anon','authenticated','PUBLIC')
  ) into v_leaked;
  if v_leaked then raise exception 'skill table must stay private'; end if;
end;
$no_new_privileges$;

commit;
