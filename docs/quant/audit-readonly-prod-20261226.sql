-- STRICTLY READ-ONLY production audit (single SELECT; no mutation, migration, deploy or secret read).
select jsonb_build_object(
 'research_evaluations_total', (select count(*) from nexus.quant_research_evaluations),
 'research_distinct_provenance', (select count(distinct provenance_ref) from nexus.quant_research_evaluations),
 'research_groups', (select jsonb_agg(jsonb_build_object('group', g, 'rows', rows, 'distinct_refs', refs) order by g)
   from (select split_part(provenance_ref,':',1) g, count(*) rows, count(distinct provenance_ref) refs
    from nexus.quant_research_evaluations group by 1) q),
 'universe_scan', (select jsonb_build_object('total',count(*),
   'pass',count(*) filter(where terminal_status='PASS'),
   'rejected',count(*) filter(where terminal_status='REJECTED'),
   'error',count(*) filter(where terminal_status='ERROR')) from nexus.quant_universe_scan_results),
 'ict_quant_decisions', (select jsonb_build_object('total',count(*),
   'accepted',count(*) filter(where decision_status='ACCEPTED'),
   'rejected',count(*) filter(where decision_status='REJECTED')) from nexus.quant_ict_quant_decisions),
 'tasks', (select jsonb_build_object('total',count(*),
   'succeeded',count(*) filter(where status='succeeded'),
   'dead_letter',count(*) filter(where status='dead_letter'),
   'quant_analyze_succeeded',count(*) filter(where task_type='quant.analyze' and status='succeeded'),
   'quant_universe_scan_succeeded',count(*) filter(where task_type='quant.universe_scan' and status='succeeded')
   ) from nexus.tasks),
 'task_breakdown', (select jsonb_agg(jsonb_build_object('type',task_type,'status',status,'n',n) order by task_type,status)
   from (select task_type,status,count(*) n from nexus.tasks group by 1,2) t),
 'ict_scan_results', (select jsonb_build_object('total',count(*),
   'signal_ready',count(*) filter(where status='SIGNAL_READY'),
   'by_timeframe',(select jsonb_agg(jsonb_build_object('timeframe',timeframe,'n',n,'signal_ready',sr) order by timeframe)
     from (select timeframe,count(*) n,count(*) filter(where status='SIGNAL_READY') sr
      from nexus.quant_ict_scan_results group by 1) x)) from nexus.quant_ict_scan_results),
 'paper_mvp', (select jsonb_build_object('accounts',(select count(*) from nexus.paper_mvp_accounts),
   'plans',(select count(*) from nexus.paper_mvp_plans),
   'fills',(select count(*) from nexus.paper_mvp_fills),
   'exit_events',(select count(*) from nexus.paper_mvp_exit_events),
   'marks',(select count(*) from nexus.paper_mvp_marks))),
 'evaluations', (select count(*) from nexus.evaluations),
 'audit_events', (select count(*) from nexus.audit_events),
 'memory_records', (select count(*) from nexus.memory_records),
 'worker_tokens', (select count(*) from nexus.worker_tokens),
 'runtime_controls', (select jsonb_build_object('worker_enabled',worker_enabled,'paused',paused,
   'kill_switch',kill_switch,'autonomy_stage',autonomy_stage,'daily_budget_usd',daily_budget_usd,
   'max_concurrency',max_concurrency,'updated_by',updated_by,'reason',reason) from nexus.runtime_controls),
 'approved_agents', (select jsonb_agg(division_code || ':' || status order by division_code)
   from nexus.agents where status='approved'),
 'pg_cron_jobs', (select jsonb_agg(jsonb_build_object('jobid',jobid,'schedule',schedule) order by jobid) from cron.job),
 'deployed_nexus_tables', (select jsonb_agg(table_name order by table_name)
   from information_schema.tables where table_schema='nexus'),
 'cron_jobs', (select jsonb_agg(jsonb_build_object('jobid',jobid,'schedule',schedule,'command',left(command,300))) from cron.job),
 'ict_quant_bridge_tasks', (select jsonb_agg(jsonb_build_object('status',status,'n',n)) from (select status,count(*) n from nexus.tasks where input_ref like '%ict_result_id%' group by 1) b),
 'quant_formula_history', (select jsonb_agg(jsonb_build_object('symbol',symbol,'timeframe',timeframe,'engine_version',engine_version,'revision',revision,'last_bar_as_of',last_bar_as_of,'sample_count',sample_count,'updated_at',updated_at)) from nexus.quant_formula_history where symbol='BTCUSDT')
)::text as audit_json;
