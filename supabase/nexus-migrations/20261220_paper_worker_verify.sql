-- Single-row read-only production evidence after activation.
select
  (select status from nexus.agents where division_code='04' and name='Paper Trading Agent' limit 1) as paper_agent_status,
  (select paper_worker_enabled from nexus.runtime_controls limit 1) as paper_worker_enabled,
  (select worker_enabled from nexus.runtime_controls limit 1) as worker_enabled,
  (select paused from nexus.runtime_controls limit 1) as paused,
  (select kill_switch from nexus.runtime_controls limit 1) as kill_switch,
  (select autonomy_stage from nexus.runtime_controls limit 1) as autonomy_stage,
  (select daily_budget_usd from nexus.runtime_controls limit 1) as daily_budget_usd,
  (select count(*) from nexus.quant_ict_quant_decisions) as decisions,
  (select count(*) from nexus.quant_ict_quant_decisions where decision_status='ACCEPTED') as accepted,
  (select count(*) from nexus.quant_ict_quant_decisions where decision_status='REJECTED') as rejected,
  (select count(*) from nexus.tasks where task_type in ('paper.cycle','paper.monitor')) as paper_tasks,
  (select count(*) from nexus.paper_mvp_plans) as paper_plans,
  (select count(*) from nexus.paper_mvp_fills) as paper_fills;
