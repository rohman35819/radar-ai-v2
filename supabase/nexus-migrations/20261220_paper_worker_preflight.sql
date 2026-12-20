-- Read-only production preflight before Paper worker activation.
select
  (select count(*) from nexus.agents where division_code='04' and name='Paper Trading Agent') as paper_agents,
  (select status from nexus.agents where division_code='04' and name='Paper Trading Agent' limit 1) as paper_agent_status,
  (to_regclass('nexus.owner_subject_registry') is not null) as owner_registry_present,
  (select worker_enabled from nexus.runtime_controls limit 1) as worker_enabled,
  (select paused from nexus.runtime_controls limit 1) as paused,
  (select kill_switch from nexus.runtime_controls limit 1) as kill_switch,
  (select autonomy_stage from nexus.runtime_controls limit 1) as autonomy_stage,
  (select count(*) from nexus.tasks) as tasks,
  (select count(*) from nexus.quant_ict_scan_results) as ict_results,
  (select count(*) from nexus.quant_ict_quant_decisions) as decisions;
