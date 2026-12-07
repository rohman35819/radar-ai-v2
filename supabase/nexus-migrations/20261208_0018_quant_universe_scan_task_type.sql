-- Give ICT universe scans a dedicated task type while preserving ordinary Quant analysis.
-- This updates the enqueue allowlist, claim admission, scheduler, and fenced persistence RPC.
-- No task permission profile, runtime control, Paper, Testnet, live-order or withdrawal setting changes.
begin;

do $$
declare
  v_def text;
  v_new text;
begin
  -- The generic enqueue RPC continues to accept quant.analyze and additionally
  -- accepts the distinct universe-scan task. Both remain assigned to Division 04
  -- and retain the same proposal-only agent checks, attempt count and deadline.
  v_def := pg_get_functiondef('public.nexus_enqueue_task(text,text,text,text,smallint)'::regprocedure);
  v_new := replace(v_def,
    '(''knowledge.ingest'',''knowledge.approve'',''system.healthcheck'',''quant.analyze'')',
    '(''knowledge.ingest'',''knowledge.approve'',''system.healthcheck'',''quant.analyze'',''quant.universe_scan'')');
  v_new := replace(v_new, 'p_task_type=''quant.analyze''',
    'p_task_type in (''quant.analyze'',''quant.universe_scan'')');
  if v_new = v_def or position('quant.universe_scan' in v_new)=0 then
    raise exception 'could not extend nexus_enqueue_task allowlist safely';
  end if;
  execute v_new;

  -- Claim admission must recognize the dedicated task type under the exact same
  -- Division 04 proposal-only capability gate.
  v_def := pg_get_functiondef('public.nexus_claim_task(text,integer)'::regprocedure);
  v_new := replace(v_def, 't.task_type=''quant.analyze''',
    't.task_type in (''quant.analyze'',''quant.universe_scan'')');
  if v_new = v_def then raise exception 'could not extend nexus_claim_task admission'; end if;
  execute v_new;

  -- Shared backpressure counts both Quant task types.
  v_def := pg_get_functiondef('public.nexus_enqueue_due_quant_tasks(timestamp with time zone)'::regprocedure);
  v_new := replace(v_def, 'task_type=''quant.analyze''',
    'task_type in (''quant.analyze'',''quant.universe_scan'')');
  if v_new = v_def then raise exception 'could not extend Quant scheduler backpressure'; end if;
  execute v_new;

  -- ICT scheduler now enqueues only quant.universe_scan.
  v_def := pg_get_functiondef('public.nexus_enqueue_due_ict_scan_tasks(timestamp with time zone)'::regprocedure);
  v_new := replace(v_def, 'task_type=''quant.analyze''',
    'task_type in (''quant.analyze'',''quant.universe_scan'')');
  v_new := replace(v_new, 'nexus_enqueue_task(''quant.analyze''',
    'nexus_enqueue_task(''quant.universe_scan''');
  if v_new = v_def or position('nexus_enqueue_task(''quant.analyze''' in v_new)>0 then
    raise exception 'could not rename ICT scheduler task type while retaining shared backpressure';
  end if;
  execute v_new;

  -- The result persistence RPC only accepts a live lease for the new task type.
  v_def := pg_get_functiondef('public.nexus_store_ict_universe_scan(uuid,text,bigint,text,jsonb,jsonb,timestamp with time zone,jsonb)'::regprocedure);
  v_new := replace(v_def, 't.task_type=''quant.analyze''', 't.task_type=''quant.universe_scan''');
  if v_new = v_def then raise exception 'could not rename ICT persistence task guard'; end if;
  execute v_new;
end $$;

-- Define the final enqueue allowlist explicitly. Keeping this as a full function
-- replacement avoids relying on formatting-sensitive source-text substitutions.
create or replace function public.nexus_enqueue_task(
 p_task_type text,p_requested_by text,p_idempotency_key text,p_input_ref text default null,p_priority smallint default 0
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_id uuid; v_agent_id uuid;
begin
 if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan') then
  raise exception 'task type not allowlisted';
 end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type in ('quant.analyze','quant.universe_scan') then
  select id into v_agent_id from nexus.agents where division_code='04' and name='Quant Trading Agent'
   and version='1.0.0' and status='approved' and capability_manifest->>'read_public_market'='true'
   and capability_manifest->>'run_quant_engine'='true' and capability_manifest->>'execute_trade'='false'
   and capability_manifest->>'withdraw'='false' limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_input_ref is null or octet_length(p_input_ref)>2048 then raise exception 'quant input required or too large'; end if;
 end if;
 insert into nexus.tasks as existing(task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,input_ref,priority,max_attempts,deadline_at)
 values(p_task_type,p_requested_by,v_agent_id,case when p_task_type in ('quant.analyze','quant.universe_scan') then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type in ('quant.analyze','quant.universe_scan') then 3 else 1 end,
  case when p_task_type in ('quant.analyze','quant.universe_scan') then now()+interval '15 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end $function$;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role;

commit;
