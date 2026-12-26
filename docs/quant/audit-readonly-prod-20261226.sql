-- STRICTLY READ-ONLY production audit (SELECT only; no mutation, migration, deploy or secret read).
select 'research_evaluations_total' as metric, count(*)::text as value from nexus.quant_research_evaluations
union all select 'research_distinct_provenance', count(distinct provenance_ref)::text from nexus.quant_research_evaluations
union all select 'research_provenance_list', string_agg(provenance_ref, ', ' order by provenance_ref) from (select distinct provenance_ref from nexus.quant_research_evaluations) q
union all select 'universe_scan_rows', count(*)::text from nexus.quant_universe_scan_results
union all select 'universe_scan_pass', count(*) filter (where terminal_status='PASS')::text from nexus.quant_universe_scan_results
union all select 'universe_scan_rejected', count(*) filter (where terminal_status='REJECTED')::text from nexus.quant_universe_scan_results
union all select 'universe_scan_error', count(*) filter (where terminal_status='ERROR')::text from nexus.quant_universe_scan_results
union all select 'ict_quant_decisions_total', count(*)::text from nexus.quant_ict_quant_decisions
union all select 'ict_quant_decisions_accepted', count(*) filter (where decision_status='ACCEPTED')::text from nexus.quant_ict_quant_decisions
union all select 'tasks_total', count(*)::text from nexus.tasks
union all select 'tasks_succeeded', count(*) filter (where status='succeeded')::text from nexus.tasks
union all select 'tasks_dead_letter', count(*) filter (where status='dead_letter')::text from nexus.tasks
union all select 'tasks_quant_analyze_succeeded', count(*) filter (where task_type='quant.analyze' and status='succeeded')::text from nexus.tasks
union all select 'tasks_quant_universe_scan_succeeded', count(*) filter (where task_type='quant.universe_scan' and status='succeeded')::text from nexus.tasks
union all select 'task_results', count(*)::text from nexus.task_results
union all select 'audit_events', count(*)::text from nexus.audit_events
union all select 'memory_records', count(*)::text from nexus.memory_records
union all select 'paper_mvp_plans', count(*)::text from nexus.paper_mvp_plans
union all select 'paper_mvp_fills', count(*)::text from nexus.paper_mvp_fills
union all select 'paper_ledger_rows', count(*)::text from nexus.paper_ledger
union all select 'paper_learning_evaluations', count(*)::text from nexus.paper_learning_evaluations
union all select 'runtime_controls', (worker_enabled::text || '|paused=' || paused::text || '|kill_switch=' || kill_switch::text || '|autonomy_stage=' || autonomy_stage::text || '|budget=' || daily_budget_usd::text || '|concurrency=' || max_concurrency::text) from nexus.runtime_controls
union all select 'approved_agents', string_agg(division_code || ':' || status, ', ' order by division_code) from nexus.agents where status='approved'
union all select 'pg_cron_jobs', string_agg(jobid::text || ':' || schedule, ', ' order by jobid) from cron.job;
select split_part(provenance_ref,':',1) as provenance_group, count(*) as rows,
 count(distinct provenance_ref) as distinct_refs, min(provenance_ref) as first_ref, max(provenance_ref) as last_ref
from nexus.quant_research_evaluations group by 1 order by 1;
select task_type, status, count(*) as n from nexus.tasks group by 1,2 order by 1,2;
