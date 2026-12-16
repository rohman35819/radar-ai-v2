-- Keep ICT scheduler backpressure shared with regular Quant analysis.
-- The ICT enqueue path uses quant.universe_scan; active Quant capacity includes both types.
begin;
do $$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('public.nexus_enqueue_due_ict_scan_tasks(timestamp with time zone)'::regprocedure);
  v_new := replace(v_def, 'where task_type=''quant.universe_scan'' and status',
    'where task_type in (''quant.analyze'',''quant.universe_scan'') and status');
  if v_new = v_def then
    if position('task_type in (''quant.analyze'',''quant.universe_scan'')' in v_def)=0 then
      raise exception 'ICT scheduler shared Quant backpressure contract is missing';
    end if;
  else
    execute v_new;
  end if;
end $$;
commit;
