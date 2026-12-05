-- Durable, versioned Quant rolling raw-formula history. Service-role RPC only.
create table if not exists nexus.quant_formula_history (
  symbol text not null,
  timeframe text not null,
  engine_version text not null,
  revision bigint not null default 0 check (revision >= 0),
  last_bar_as_of timestamptz,
  history jsonb not null default '{}'::jsonb check (jsonb_typeof(history) = 'object'),
  sample_count integer not null default 0 check (sample_count between 0 and 120),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (symbol,timeframe)
);
alter table nexus.quant_formula_history enable row level security;
alter table nexus.quant_formula_history force row level security;
revoke all on nexus.quant_formula_history from public,anon,authenticated,service_role;

create or replace function nexus.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare v_row nexus.quant_formula_history%rowtype;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) is distinct from 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) is distinct from 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

 then
    raise exception 'quant_history_load_arguments_invalid';
  end if;
  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe and engine_version=p_engine_version;
  if not found then
    return jsonb_build_object('revision',0,'last_bar_as_of',null,'history','{}'::jsonb,'sample_count',0,
      'engine_version',p_engine_version);
  end if;
  return jsonb_build_object('revision',v_row.revision,'last_bar_as_of',v_row.last_bar_as_of,
    'history',v_row.history,'sample_count',v_row.sample_count,'engine_version',v_row.engine_version);
end
$function$;
revoke all on function nexus.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function public.nexus_load_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_load_quant_formula_history(p_symbol,p_timeframe,p_engine_version);
$function$;
revoke all on function public.nexus_load_quant_formula_history(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_load_quant_formula_history(text,text,text) to service_role;

create or replace function nexus.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, nexus
as $function$
declare
  v_controls nexus.runtime_controls%rowtype; v_task nexus.tasks%rowtype;
  v_row nexus.quant_formula_history%rowtype; v_key text; v_values jsonb; v_sample jsonb;
  v_sample_count integer := 0; v_interval interval; v_now timestamptz := clock_timestamp();
  v_revision bigint;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z0-9]{5,20}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_timeframe is null or p_timeframe not in ('M5','M15','M30','H1','H4','D1')
     or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_expected_revision is null or p_expected_revision < 0
     or p_last_bar_as_of is null or p_last_bar_as_of > v_now
     or p_history is null or jsonb_typeof(p_history) <> 'object'
     or p_task_id is null or p_worker is null or p_worker !~ '^[A-Za-z0-9._:-]{1,128}
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;


     or p_fencing_token is null or p_fencing_token < 1 then
    raise exception 'quant_history_save_arguments_invalid';
  end if;
  v_interval := case p_timeframe
    when 'M5' then interval '10 minutes' when 'M15' then interval '30 minutes'
    when 'M30' then interval '1 hour' when 'H1' then interval '2 hours'
    when 'H4' then interval '8 hours' else interval '2 days' end;
  if p_last_bar_as_of < v_now - v_interval then raise exception 'quant_history_source_bar_stale'; end if;
  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
     or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency <> 1
     or v_controls.autonomy_stage <> 1 then
    raise exception 'quant_history_runtime_controls_denied';
  end if;
  select * into v_task from nexus.tasks where id=p_task_id and task_type='quant.analyze'
    and status='running' and lease_owner=p_worker and fencing_token=p_fencing_token
    and lease_expires_at > v_now and deadline_at > v_now;
  if not found then raise exception 'quant_history_task_lease_invalid'; end if;
  if jsonb_object_length(p_history) > 228 then raise exception 'quant_history_formula_count_invalid'; end if;
  for v_key,v_values in select key,value from jsonb_each(p_history) loop
    if v_key !~ '^[a-z0-9_]{1,64}$' or jsonb_typeof(v_values) <> 'array'
       or jsonb_array_length(v_values) > 120 then
      raise exception 'quant_history_formula_values_invalid';
    end if;
    v_sample_count := greatest(v_sample_count,jsonb_array_length(v_values));
    for v_sample in select value from jsonb_array_elements(v_values) loop
      if jsonb_typeof(v_sample) <> 'number' or abs((v_sample#>>'{}')::numeric) > 1000000000000 then
        raise exception 'quant_history_sample_invalid';
      end if;
    end loop;
  end loop;

  select * into v_row from nexus.quant_formula_history
   where symbol=p_symbol and timeframe=p_timeframe for update;
  if not found then
    if p_expected_revision <> 0 then raise exception 'quant_history_revision_conflict'; end if;
    insert into nexus.quant_formula_history(symbol,timeframe,engine_version,revision,last_bar_as_of,history,sample_count)
    values(p_symbol,p_timeframe,p_engine_version,1,p_last_bar_as_of,p_history,v_sample_count)
    returning revision into v_revision;
  elsif v_row.engine_version <> p_engine_version then
    if p_expected_revision <> 0 then raise exception 'quant_history_engine_version_conflict'; end if;
    update nexus.quant_formula_history set engine_version=p_engine_version,revision=1,
      last_bar_as_of=p_last_bar_as_of,history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  else
    if v_row.revision <> p_expected_revision then raise exception 'quant_history_revision_conflict'; end if;
    if v_row.last_bar_as_of is not null and p_last_bar_as_of <= v_row.last_bar_as_of then
      return jsonb_build_object('status','no_change','revision',v_row.revision,'sample_count',v_row.sample_count);
    end if;
    update nexus.quant_formula_history set revision=revision+1,last_bar_as_of=p_last_bar_as_of,
      history=p_history,sample_count=v_sample_count,updated_at=v_now
      where symbol=p_symbol and timeframe=p_timeframe returning revision into v_revision;
  end if;
  return jsonb_build_object('status','saved','revision',v_revision,'sample_count',v_sample_count);
end
$function$;
revoke all on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function nexus.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

create or replace function public.nexus_save_quant_formula_history(
  p_symbol text, p_timeframe text, p_engine_version text, p_expected_revision bigint,
  p_last_bar_as_of timestamptz, p_history jsonb, p_task_id uuid, p_worker text, p_fencing_token bigint
) returns jsonb
language sql security invoker set search_path = pg_catalog, nexus
as $function$
  select nexus.nexus_save_quant_formula_history(p_symbol,p_timeframe,p_engine_version,p_expected_revision,
    p_last_bar_as_of,p_history,p_task_id,p_worker,p_fencing_token);
$function$;
revoke all on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.nexus_save_quant_formula_history(text,text,text,bigint,timestamptz,jsonb,uuid,text,bigint) to service_role;

