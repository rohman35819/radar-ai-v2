-- Additive NEURALESE N1 ingress for authenticated NEXUS orchestration RPC calls.
-- The existing orchestrate functions remain the policy/approval/queue authority.
begin;

create or replace function public.nexus_dispatch_neurales(
 p_owner_subject text,
 p_envelope jsonb,
 p_priority smallint default 0
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,nexus
as $function$
declare
 v_goal text;
 v_corr text;
 v_ts timestamptz;
 v_ttl_ms bigint:=30000;
 v_divisions text[];
 v_result jsonb;
begin
 if p_envelope is null or jsonb_typeof(p_envelope) is distinct from 'object'
   or octet_length(p_envelope::text)>16384 then
  raise exception 'NEURALESE_INVALID_ENVELOPE' using errcode='22023';
 end if;
 if exists (
  select 1 from jsonb_object_keys(p_envelope) as item(key)
  where item.key not in ('v','id','ts','src','dst','kind','op','cid','body',
   'ttl_ms','seq','trace','idem','authz')
 ) then
  raise exception 'NEURALESE_UNKNOWN_FIELD' using errcode='22023';
 end if;
 if not (p_envelope ?& array['v','id','ts','src','dst','kind','op','cid','body'])
   or p_envelope->>'v'<>'N1'
   or jsonb_typeof(p_envelope->'id')<>'string'
   or jsonb_typeof(p_envelope->'ts')<>'string'
   or jsonb_typeof(p_envelope->'src')<>'string'
   or jsonb_typeof(p_envelope->'dst')<>'string'
   or jsonb_typeof(p_envelope->'kind')<>'string'
   or jsonb_typeof(p_envelope->'op')<>'string'
   or jsonb_typeof(p_envelope->'cid')<>'string'
   or jsonb_typeof(p_envelope->'body')<>'object' then
  raise exception 'NEURALESE_INVALID_ENVELOPE_FIELDS' using errcode='22023';
 end if;
 if length(p_envelope->>'id') not between 1 and 160
   or length(p_envelope->>'cid') not between 1 and 128
   or p_envelope->>'src'<>'nexus'
   or p_envelope->>'dst'<>'nexus-orchestrator'
   or p_envelope->>'kind'<>'REQ'
   or p_envelope->>'op'<>'TASK.SUBMIT' then
  raise exception 'NEURALESE_ROUTE_OR_OPERATION_REJECTED' using errcode='22023';
 end if;
 if (p_envelope->>'ts') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,3})?Z$' then
  raise exception 'NEURALESE_INVALID_TIMESTAMP' using errcode='22023';
 end if;
 begin
  v_ts:=(p_envelope->>'ts')::timestamptz;
 exception when others then
  raise exception 'NEURALESE_INVALID_TIMESTAMP' using errcode='22023';
 end;
 if p_envelope ? 'ttl_ms' then
  if jsonb_typeof(p_envelope->'ttl_ms') is distinct from 'number'
    or (p_envelope->>'ttl_ms') !~ '^[0-9]+$' then
   raise exception 'NEURALESE_INVALID_TTL' using errcode='22023';
  end if;
  v_ttl_ms:=(p_envelope->>'ttl_ms')::bigint;
 end if;
 if v_ttl_ms not between 1 and 60000
   or v_ts>clock_timestamp()+interval '30 seconds'
   or clock_timestamp()-v_ts>make_interval(secs=>v_ttl_ms::double precision/1000) then
  raise exception 'NEURALESE_MESSAGE_EXPIRED_OR_INVALID_TTL' using errcode='22023';
 end if;
 if exists (
  select 1 from jsonb_object_keys(p_envelope->'body') as item(key)
  where item.key not in ('goal','division_codes')
 ) or jsonb_typeof(p_envelope->'body'->'goal') is distinct from 'string' then
  raise exception 'NEURALESE_INVALID_TASK_BODY' using errcode='22023';
 end if;
 v_goal:=p_envelope->'body'->>'goal';
 if length(trim(v_goal)) not between 3 and 4000 then
  raise exception 'NEURALESE_INVALID_GOAL' using errcode='22023';
 end if;
 v_corr:=p_envelope->>'cid';

 if p_envelope->'body' ? 'division_codes' then
  if jsonb_typeof(p_envelope->'body'->'division_codes') is distinct from 'array' then
   raise exception 'NEURALESE_INVALID_DIVISION_LIST' using errcode='22023';
  end if;
  if jsonb_array_length(p_envelope->'body'->'division_codes') not between 1 and 4
    or exists(select 1 from jsonb_array_elements(p_envelope->'body'->'division_codes') as item(value)
      where jsonb_typeof(item.value) is distinct from 'string') then
   raise exception 'NEURALESE_INVALID_DIVISION_LIST' using errcode='22023';
  end if;
  select array_agg(item.value #>> '{}') into v_divisions
  from jsonb_array_elements(p_envelope->'body'->'division_codes') as item(value);
  if exists(select 1 from unnest(v_divisions) as code where code !~ '^0[1-8]$')
    or (select count(distinct code) from unnest(v_divisions) as code)<>cardinality(v_divisions) then
   raise exception 'NEURALESE_INVALID_DIVISION_LIST' using errcode='22023';
  end if;
  v_result:=public.nexus_orchestrate_multi(
   p_owner_subject,v_goal,v_divisions,coalesce(p_priority,0),v_corr
  );
 else
  v_result:=public.nexus_orchestrate(
   p_owner_subject,v_goal,coalesce(p_priority,0),v_corr
  );
 end if;

 return coalesce(v_result,'{}'::jsonb)||jsonb_build_object(
  'protocol','NEURALESE_N1','message_id',p_envelope->>'id'
 );
end
$function$;

revoke all on function public.nexus_dispatch_neurales(text,jsonb,smallint) from public,anon,authenticated;
grant execute on function public.nexus_dispatch_neurales(text,jsonb,smallint) to service_role;
comment on function public.nexus_dispatch_neurales(text,jsonb,smallint) is
 'NEXUS-only NEURALESE N1 ingress. Validates authenticated service-side envelope then delegates to existing owner-scoped orchestration policy.';

commit;
 then
  raise exception 'NEURALESE_INVALID_TIMESTAMP' using errcode='22023';
 end if;
 begin
  v_ts:=(p_envelope->>'ts')::timestamptz;
 exception when others then
  raise exception 'NEURALESE_INVALID_TIMESTAMP' using errcode='22023';
 end;
 if p_envelope ? 'ttl_ms' then
  if jsonb_typeof(p_envelope->'ttl_ms') is distinct from 'number'
    or (p_envelope->>'ttl_ms') !~ '^[0-9]+$' then
   raise exception 'NEURALESE_INVALID_TTL' using errcode='22023';
  end if;
  v_ttl_ms:=(p_envelope->>'ttl_ms')::bigint;
 end if;
 if v_ttl_ms not between 1 and 60000
   or v_ts>clock_timestamp()+interval '30 seconds'
   or clock_timestamp()-v_ts>make_interval(secs=>v_ttl_ms::double precision/1000) then
  raise exception 'NEURALESE_MESSAGE_EXPIRED_OR_INVALID_TTL' using errcode='22023';
 end if;
 if exists (
  select 1 from jsonb_object_keys(p_envelope->'body') as item(key)
  where item.key not in ('goal','division_codes')
 ) or jsonb_typeof(p_envelope->'body'->'goal') is distinct from 'string' then
  raise exception 'NEURALESE_INVALID_TASK_BODY' using errcode='22023';
 end if;
 v_goal:=p_envelope->'body'->>'goal';
 if length(trim(v_goal)) not between 3 and 4000 then
  raise exception 'NEURALESE_INVALID_GOAL' using errcode='22023';
 end if;
 v_corr:=p_envelope->>'cid';

 if p_envelope->'body' ? 'division_codes' then
  if jsonb_typeof(p_envelope->'body'->'division_codes') is distinct from 'array'
    or jsonb_array_length(p_envelope->'body'->'division_codes') not between 1 and 4
    or exists(select 1 from jsonb_array_elements(p_envelope->'body'->'division_codes') as item(value)
      where jsonb_typeof(item.value) is distinct from 'string') then
   raise exception 'NEURALESE_INVALID_DIVISION_LIST' using errcode='22023';
  end if;
  select array_agg(item.value #>> '{}') into v_divisions
  from jsonb_array_elements(p_envelope->'body'->'division_codes') as item(value);
  if exists(select 1 from unnest(v_divisions) as code where code !~ '^0[1-8]$')
    or (select count(distinct code) from unnest(v_divisions) as code)<>cardinality(v_divisions) then
   raise exception 'NEURALESE_INVALID_DIVISION_LIST' using errcode='22023';
  end if;
  v_result:=public.nexus_orchestrate_multi(
   p_owner_subject,v_goal,v_divisions,coalesce(p_priority,0),v_corr
  );
 else
  v_result:=public.nexus_orchestrate(
   p_owner_subject,v_goal,coalesce(p_priority,0),v_corr
  );
 end if;

 return coalesce(v_result,'{}'::jsonb)||jsonb_build_object(
  'protocol','NEURALESE_N1','message_id',p_envelope->>'id'
 );
end
$function$;

revoke all on function public.nexus_dispatch_neurales(text,jsonb,smallint) from public,anon,authenticated;
grant execute on function public.nexus_dispatch_neurales(text,jsonb,smallint) to service_role;
comment on function public.nexus_dispatch_neurales(text,jsonb,smallint) is
 'NEXUS-only NEURALESE N1 ingress. Validates authenticated service-side envelope then delegates to existing owner-scoped orchestration policy.';

commit;
