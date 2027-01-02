-- DISPOSABLE smoke: nexus.audit_events append-only invariant (Hambatan 9).
-- Never apply to production.
begin;

do $append_only$
declare
  v_before bigint;
  v_after bigint;
  v_update_rejected boolean := false;
  v_delete_rejected boolean := false;
  v_insert_ok boolean := false;
begin
  select count(*) into v_before from nexus.audit_events;
  if not exists (
    select 1 from pg_trigger
     where tgname='audit_events_append_only'
       and tgrelid='nexus.audit_events'::regclass and not tgisinternal
  ) then raise exception 'append-only trigger missing'; end if;

  -- Even the table owner / privileged role is blocked by the append-only trigger.
  begin
    update nexus.audit_events set outcome='success' where id=(select id from nexus.audit_events limit 1);
  exception when sqlstate '55000' then v_update_rejected := true;
  end;
  begin
    delete from nexus.audit_events where id=(select id from nexus.audit_events limit 1);
  exception when sqlstate '55000' then v_delete_rejected := true;
  end;

  -- service_role has no direct table access (only SECURITY DEFINER RPCs).
  set local role service_role;
  begin
    perform 1 from nexus.audit_events limit 1;
    raise exception 'service_role unexpectedly has direct audit table access';
  exception when insufficient_privilege then null;
  end;
  reset role;

  if not v_update_rejected then raise exception 'audit UPDATE was not rejected'; end if;
  if not v_delete_rejected then raise exception 'audit DELETE was not rejected'; end if;

  -- Append (INSERT via canonical RPC) must still work.
  v_insert_ok := public.nexus_record_worker_tick(
    'append-only-smoke', gen_random_uuid()::text, 'idle', null, 'append-only smoke');
  if not v_insert_ok then raise exception 'audit INSERT via canonical RPC blocked'; end if;

  select count(*) into v_after from nexus.audit_events;
  if v_after <> v_before + 1 then
    raise exception 'audit count changed unexpectedly: before=%, after=%', v_before, v_after;
  end if;
end
$append_only$;

rollback;
