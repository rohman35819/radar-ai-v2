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

commit;
