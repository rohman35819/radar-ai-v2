-- Single-row read-only production signal/decision evidence through the deployed bridge.
select
  (select count(*) from nexus.quant_ict_scan_results) as ict_scan_results,
  (select count(*) from nexus.tasks where requested_by='system:ict-quant-bridge') as bridge_tasks,
  (select count(*) from nexus.quant_ict_quant_decisions) as decisions,
  (select count(*) from nexus.quant_ict_quant_decisions where decision_status='ACCEPTED') as accepted,
  (select count(*) from nexus.quant_ict_quant_decisions where decision_status='REJECTED') as rejected,
  (select coalesce(jsonb_agg(jsonb_build_object('id',id,'symbol',symbol,'timeframe',timeframe,
     'status',status,'bias',bias,'confluence_score',confluence_score,'closed_candle_at',closed_candle_at)
     order by id desc),'[]'::jsonb) from (select * from nexus.quant_ict_scan_results order by id desc limit 5) x) as recent_signals,
  (select coalesce(jsonb_agg(jsonb_build_object('id',id,'status',decision_status,'reason_codes',reason_codes,
     'notional_usd',notional_usd,'quantity',quantity,'ict_result_id',ict_result_id,'quant_task_id',quant_task_id)
     order by created_at desc),'[]'::jsonb) from (select * from nexus.quant_ict_quant_decisions order by created_at desc limit 5) y) as recent_decisions;
