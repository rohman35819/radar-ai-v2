-- STRICTLY READ-ONLY SELECT-only audit of genuine Quant Gate signals (0.65 / 0.60).
-- No mutation, no migration, no secret/private-account access. Bounded aggregates only.
select jsonb_build_object(
  'window', '7 days',
  'quant_analyze_output_states_7d', (
    select jsonb_agg(jsonb_build_object('signal_state', signal_state, 'n', n,
             'max_score', round(max_score, 6), 'max_risk', round(max_risk, 6)) order by n desc)
    from (
      select signal_state, count(*) as n,
             max(score) as max_score, max(risk) as max_risk
      from (
        select jsonb_extract_path_text(payload, 'signal_state') as signal_state,
               nullif(jsonb_extract_path_text(payload, 'composite_alpha_score'), '')::numeric as score,
               nullif(jsonb_extract_path_text(payload, 'risk_filter_strength'), '')::numeric as risk
        from (
          select substring(output_ref from 'quant\.analyze:(.*)$')::jsonb as payload
          from nexus.tasks
          where task_type = 'quant.analyze' and status = 'succeeded'
            and output_ref like 'quant.analyze:%'
            and updated_at > now() - interval '7 days'
          limit 5000
        ) p
      ) q
      group by 1
    ) s
  ),
  'quant_analyze_top_blockers_7d', (
    select jsonb_agg(jsonb_build_object('blocker', blocker, 'n', n) order by n desc)
    from (
      select b as blocker, count(*) as n
      from (
        select jsonb_array_elements_text(coalesce(jsonb_extract_path(payload, 'blockers'), '[]'::jsonb)) as b
        from (
          select substring(output_ref from 'quant\.analyze:(.*)$')::jsonb as payload
          from nexus.tasks
          where task_type = 'quant.analyze' and status = 'succeeded'
            and output_ref like 'quant.analyze:%'
            and updated_at > now() - interval '7 days'
          limit 5000
        ) p
      ) x
      group by 1
      order by 2 desc
      limit 15
    ) z
  ),
  'quant_analyze_gate_pass_7d', (
    select count(*) from (
      select substring(output_ref from 'quant\.analyze:(.*)$')::jsonb as payload
      from nexus.tasks
      where task_type = 'quant.analyze' and status = 'succeeded'
        and output_ref like 'quant.analyze:%'
        and updated_at > now() - interval '7 days'
      limit 5000
    ) p
    where jsonb_extract_path_text(payload, 'signal_state') = 'SIGNAL_READY'
      and abs(nullif(jsonb_extract_path_text(payload, 'composite_alpha_score'), '')::numeric) >= 0.65
      and nullif(jsonb_extract_path_text(payload, 'risk_filter_strength'), '')::numeric >= 0.60
      and jsonb_extract_path_text(payload, 'trade_plan', 'status') = 'PROPOSAL_ONLY'
  ),
  'quant_universe_scan_results', (
    select jsonb_build_object(
      'total', count(*),
      'by_status', (select jsonb_agg(jsonb_build_object('s', s, 'n', n) order by n desc)
        from (select terminal_status s, count(*) n from nexus.quant_universe_scan_results group by 1) t),
      'top_blockers', (select jsonb_agg(jsonb_build_object('blocker', b, 'n', n) order by n desc)
        from (select x b, count(*) n from nexus.quant_universe_scan_results, unnest(blockers) x group by 1 order by 2 desc limit 15) t),
      'top_errors', (select jsonb_agg(jsonb_build_object('error', error_code, 'n', n) order by n desc)
        from (select error_code, count(*) n from nexus.quant_universe_scan_results where error_code is not null group by 1 order by 2 desc limit 15) t),
      'thresholds', (select jsonb_agg(distinct thresholds) from nexus.quant_universe_scan_results)
    ) from nexus.quant_universe_scan_results
  ),
  'ict_scan_results_7d', (
    select jsonb_build_object(
      'total', count(*),
      'by_status', (select jsonb_agg(jsonb_build_object('s', s, 'n', n) order by n desc)
        from (select status s, count(*) n from nexus.quant_ict_scan_results where created_at > now() - interval '7 days' group by 1) t),
      'signal_ready_max_confluence', (select max(confluence_score) from nexus.quant_ict_scan_results
        where created_at > now() - interval '7 days' and status = 'SIGNAL_READY')
    ) from nexus.quant_ict_scan_results where created_at > now() - interval '7 days'
  ),
  'ict_quant_decisions', (
    select jsonb_build_object('total', count(*),
      'accepted', count(*) filter (where decision_status = 'ACCEPTED'),
      'rejected', count(*) filter (where decision_status = 'REJECTED'))
    from nexus.quant_ict_quant_decisions
  ),
  'schedule_configs', (
    select jsonb_build_object(
      'quant', (select jsonb_agg(jsonb_build_object('key', schedule_key, 'symbol', symbol, 'timeframe', timeframe, 'enabled', enabled, 'seconds', timeframe_seconds))
        from nexus.quant_schedule_config),
      'ict', (select jsonb_agg(jsonb_build_object('timeframe', timeframe, 'enabled', enabled, 'seconds', timeframe_seconds))
        from nexus.quant_ict_schedule_config)
    )
  ),
  'runtime_controls', (
    select jsonb_build_object('worker_enabled', worker_enabled, 'paused', paused, 'kill_switch', kill_switch,
      'autonomy_stage', autonomy_stage, 'daily_budget_usd', daily_budget_usd, 'max_concurrency', max_concurrency)
    from nexus.runtime_controls
  ),
  'research_evaluations', (
    select jsonb_build_object('total', count(*), 'distinct_provenance', count(distinct provenance_ref),
      'groups', (select jsonb_agg(jsonb_build_object('group', g, 'n', n) order by n desc)
       from (select split_part(provenance_ref, ':', 1) g, count(*) n from nexus.quant_research_evaluations group by 1) t))
    from nexus.quant_research_evaluations
  )
)::text as audit_json;
