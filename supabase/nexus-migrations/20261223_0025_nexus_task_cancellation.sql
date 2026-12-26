-- Additive NEXUS task cancellation RPC. Disposable CI only; never apply to
-- production without explicit BOS approval.
--
-- Closes the missing cancellation transition on the canonical nexus.tasks
-- state machine (queued/claimed/running -> cancelled) with optional fencing
-- and append-only audit. Operator safety action: works even when Kill Switch
-- is active so active leases can be stopped safely.
begin;

create or replace function public.nexus_cancel_task(
  p_id uuid,
  p_actor text,
  p_reason text default null,
  p_fencing_token bigint default null
) returns boolean
language plpgsql
security definer
set search_path=pg_catalog,nexus
as $function$
declare
  v_task nexus.tasks%rowtype;
  v_previous_status text;
  v_actor text;
  v_reason text;
begin
  if p_id is null or p_actor is null or length(trim(p_actor)) not between 1 and 128 then
    raise exception 'invalid cancellation request';
  end if;
  v_actor := left(trim(p_actor), 128);
  v_reason := case when p_reason is null then null
                   else left(regexp_replace(trim(p_reason), '[^[:print:]]', ' ', 'g'), 500)
              end;

  select status into v_previous_status from nexus.tasks where id=p_id for update;
  if v_previous_status is null or v_previous_status not in ('queued','claimed','running') then
    return false;
  end if;

  update nexus.tasks
     set status='cancelled',
         lease_owner=null,
         lease_expires_at=null,
         updated_at=clock_timestamp()
   where id=p_id
     and status in ('queued','claimed','running')
     and (p_fencing_token is null or fencing_token=p_fencing_token)
   returning * into v_task;
  if not found then return false; end if;

  insert into nexus.audit_events(
    actor_type, actor_id, action, entity_type, entity_id, outcome, correlation_id, metadata
  ) values (
    'service', v_actor, 'task.cancel', 'task', v_task.id::text, 'success',
    gen_random_uuid()::text,
    jsonb_build_object(
      'task_type', v_task.task_type,
      'previous_status', v_previous_status,
      'attempt_count', v_task.attempt_count,
      'fencing_token', v_task.fencing_token,
      'reason', v_reason
    )
  );
  return true;
end
$function$;

revoke all on function public.nexus_cancel_task(uuid,text,text,bigint) from public, anon, authenticated;
grant execute on function public.nexus_cancel_task(uuid,text,text,bigint) to service_role;

comment on function public.nexus_cancel_task(uuid,text,text,bigint) is
  'Cancels a queued/claimed/running NEXUS task with optional fencing and append-only audit; service-role-only.';
commit;
