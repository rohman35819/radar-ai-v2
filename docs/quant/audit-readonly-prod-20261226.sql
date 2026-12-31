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
 'quant_analyze_succeeded_since_deploy', (select count(*) from nexus.tasks where task_type='quant.analyze' and status='succeeded' and updated_at > '2026-12-31 04:02:00+00'),
 'recent_worker_failures', (select jsonb_agg(jsonb_build_object('detail',metadata->>'detail','n',n)) from (select metadata, count(*) n from nexus.audit_events where action='worker.tick' and outcome='failure' and created_at > '2026-12-31 04:03:00+00' group by metadata) f)
)::text as audit_json;
select action, outcome, count(*) as n, max(created_at) as last_at
from nexus.audit_events where created_at > now() - interval '2 hours'
group by 1,2 order by 3 desc;
select created_at, action, outcome, left(metadata::text, 300) as metadata_excerpt
from nexus.audit_events where outcome='failure' and created_at > now() - interval '2 hours'
order by created_at desc limit 10;
select id, task_type, status, attempt_count, left(input_ref,160) as input_excerpt
from nexus.tasks where id in ('75e69acd-f8ac-43fc-af4a-7230f4caa480','a6a03b07-d96e-46ac-9e11-58e4b001c95c','77b2828a-fa08-4f52-b4fa-ed6855dc3818','55963f8b-9bfa-488a-9f8b-f9c8b1fe598f');
