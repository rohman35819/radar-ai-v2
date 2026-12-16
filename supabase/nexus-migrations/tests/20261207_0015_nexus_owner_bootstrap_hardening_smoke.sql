-- Disposable smoke: arbitrary anonymous sessions cannot claim BOS ownership.
begin;

do $privileges$
declare v_ok boolean := false;
begin
  set local role anon;
  begin
    perform public.nexus_bootstrap_owner_subject('owner-C', 'anonymous_jwt', 'anonymous attempt');
  exception when insufficient_privilege then v_ok := true;
  end;
  reset role;
  if not v_ok then raise exception 'browser role must not call bootstrap RPC'; end if;

  -- Reset the disposable registry so the positive path can be exercised.
  delete from nexus.owner_subject_registry;
end;
$privileges$;

do $unauthorized$
declare v_denied boolean := false;
begin
  set local role service_role;
  begin
    perform public.nexus_bootstrap_owner_subject('owner-D', 'anonymous_jwt', 'second anonymous session takeover');
  exception when sqlstate '42501' then v_denied := true;
  end;
  reset role;
  if not v_denied then raise exception 'ungranted anonymous subject must be denied'; end if;
end;
$unauthorized$;

do $granted$
declare v_ok boolean; v_again boolean; v_audit jsonb; v_count_before int; v_count_after int;
begin
  insert into nexus.owner_bootstrap_grant (subject, granted_by, reason)
  values ('owner-C', 'security-review', 'reviewed BOS session allowlist')
  on conflict (subject) do nothing;

  select count(*) into v_count_before from nexus.audit_events;
  set local role service_role;
  v_ok := public.nexus_bootstrap_owner_subject('owner-C', 'anonymous_jwt', 'reviewed BOS bootstrap');
  v_again := public.nexus_bootstrap_owner_subject('owner-C', 'anonymous_jwt', 'repeat bootstrap attempt');
  reset role;
  select count(*) into v_count_after from nexus.audit_events;

  if v_ok is distinct from true or v_again is distinct from false then
    raise exception 'granted bootstrap must succeed exactly once';
  end if;
  if v_count_after <> v_count_before + 1 then
    raise exception 'bootstrap must append exactly one audit event';
  end if;
  select metadata into v_audit from nexus.audit_events
  where action='owner_subject.bootstrap' order by created_at desc limit 1;
  if v_audit->>'authorization' <> 'reviewed_bootstrap_grant' then
    raise exception 'bootstrap audit must record reviewed authorization';
  end if;
  if (select count(*) from nexus.owner_subject_registry
      where subject='owner-C' and assurance_level='anonymous_jwt' and status='active') <> 1 then
    raise exception 'granted owner subject was not registered';
  end if;
end;
$granted$;

commit;
