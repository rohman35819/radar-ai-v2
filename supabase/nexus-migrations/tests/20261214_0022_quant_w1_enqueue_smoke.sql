-- Disposable proof for the additive W1 enqueue migration. Rolls back; no
-- production apply, scheduler activation, worker flag, order or withdrawal.
begin;
do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.nexus_enqueue_due_ict_quant_tasks(timestamptz)'::regprocedure)
    into v_def;
  if v_def is null then raise exception 'W1-SMOKE-01: enqueue function missing'; end if;
  if v_def not like '%M5%,%M15%' then raise exception 'W1-SMOKE-02: timeframe filter missing'; end if;
  if position('''W1''' in v_def) = 0 then raise exception 'W1-SMOKE-03: W1 not admitted'; end if;
  if v_def not like '%runtime_controls_denied%' then raise exception 'W1-SMOKE-04: controls guard removed'; end if;
  if v_def not like '%max_concurrency<>1%' then raise exception 'W1-SMOKE-05: concurrency guard removed'; end if;
  if v_def not like '%autonomy_stage<>1%' then raise exception 'W1-SMOKE-06: autonomy guard removed'; end if;
  if v_def not like '%daily_budget_usd is distinct from 0%' then raise exception 'W1-SMOKE-07: budget guard removed'; end if;
end $$;
do $$
begin
  if not has_function_privilege('service_role',
    'public.nexus_enqueue_due_ict_quant_tasks(timestamptz)', 'EXECUTE') then
    raise exception 'W1-SMOKE-08: service_role execute missing';
  end if;
  if has_function_privilege('anon',
    'public.nexus_enqueue_due_ict_quant_tasks(timestamptz)', 'EXECUTE') then
    raise exception 'W1-SMOKE-09: anon execute must be revoked';
  end if;
  if has_function_privilege('authenticated',
    'public.nexus_enqueue_due_ict_quant_tasks(timestamptz)', 'EXECUTE') then
    raise exception 'W1-SMOKE-10: authenticated execute must be revoked';
  end if;
end $$;
rollback;
