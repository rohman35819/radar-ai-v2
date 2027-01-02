-- STRICTLY READ-ONLY diagnostic audit for quant_agent_execution_failed (SELECT only).
-- No mutation, no migration, no secret read, no private exchange/account access.
-- Output is limited to sanitized aggregate error codes and bounded task metadata.
select jsonb_build_object(
  'quant_analyze_dead_letter_errors_48h', (
    select jsonb_agg(jsonb_build_object('error', error, 'n', n, 'last_seen', last_seen) order by n desc)
    from (
      select left(coalesce(output_ref, ''), 180) as error, count(*) as n, max(updated_at) as last_seen
      from nexus.tasks
      where task_type = 'quant.analyze'
        and status = 'dead_letter'
        and updated_at > now() - interval '48 hours'
      group by 1
    ) e
  ),
  'quant_analyze_succeeded_48h', (
    select count(*) from nexus.tasks
    where task_type = 'quant.analyze' and status = 'succeeded'
      and updated_at > now() - interval '48 hours'
  ),
  'btc_m5_recent_tasks', (
    select jsonb_agg(jsonb_build_object(
      'id', id, 'status', status, 'attempt', attempt_count,
      'error', left(coalesce(output_ref, ''), 180), 'updated_at', updated_at
    ) order by updated_at desc)
    from (
      select id, status, attempt_count, output_ref, updated_at
      from nexus.tasks
      where task_type = 'quant.analyze'
        and coalesce(input_ref, '') like '%BTCUSDT%'
        and coalesce(input_ref, '') like '%M5%'
        and updated_at > now() - interval '48 hours'
      order by updated_at desc
      limit 20
    ) t
  ),
  'worker_tick_errors_48h', (
    select jsonb_agg(jsonb_build_object('detail', detail, 'n', n, 'last_seen', last_seen) order by n desc)
    from (
      select left(coalesce(metadata->>'detail', ''), 180) as detail,
             count(*) as n, max(created_at) as last_seen
      from nexus.audit_events
      where action = 'worker.tick'
        and outcome = 'failure'
        and created_at > now() - interval '48 hours'
      group by 1
    ) w
  ),
  'quant_formula_history_btc', (
    select jsonb_agg(jsonb_build_object(
      'symbol', symbol, 'timeframe', timeframe, 'engine_version', engine_version,
      'revision', revision, 'last_bar_as_of', last_bar_as_of, 'updated_at', updated_at
    ) order by timeframe)
    from nexus.quant_formula_history
    where symbol = 'BTCUSDT'
  )
)::text as audit_json;
