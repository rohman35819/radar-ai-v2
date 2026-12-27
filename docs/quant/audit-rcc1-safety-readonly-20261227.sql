-- STRICTLY READ-ONLY safety audit (single SELECT; no mutation, migration or deploy).
select jsonb_build_object(
 'runtime_controls', (select jsonb_build_object('worker_enabled',worker_enabled,'paused',paused,
   'kill_switch',kill_switch,'autonomy_stage',autonomy_stage,'daily_budget_usd',daily_budget_usd,
   'max_concurrency',max_concurrency,'updated_by',updated_by,'reason',reason) from nexus.runtime_controls),
 'agents', (select jsonb_agg(jsonb_build_object('division_code',division_code,'name',name,'status',status,
   'paper_trade',capability_manifest->>'paper_trade','execute_trade',capability_manifest->>'execute_trade',
   'withdraw',capability_manifest->>'withdraw','read_private_account',capability_manifest->>'read_private_account',
   'live_trading',capability_manifest->>'live_trading') order by division_code,name) from nexus.agents),
 'paper_mvp', (select jsonb_build_object('accounts',(select count(*) from nexus.paper_mvp_accounts),
   'plans',(select count(*) from nexus.paper_mvp_plans),'fills',(select count(*) from nexus.paper_mvp_fills))),
 'ict_quant_decisions', (select jsonb_build_object('total',count(*),
   'accepted',count(*) filter(where decision_status='ACCEPTED')) from nexus.quant_ict_quant_decisions),
 'research_evaluations', (select jsonb_build_object('total',count(*),
   'distinct_provenance',count(distinct provenance_ref),
   'stratredesign',count(*) filter(where provenance_ref like 'quant-stratredesign:%'))
   from nexus.quant_research_evaluations)
)::text as safety_json;
