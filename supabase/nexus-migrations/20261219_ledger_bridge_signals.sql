-- Read-only production signal/decision evidence through the deployed bridge.
select
  (select count(*) from nexus.quant_ict_scan_results) as ict_scan_results,
  (select count(*) from nexus.tasks where requested_by='system:ict-quant-bridge') as bridge_tasks,
  (select count(*) from nexus.quant_ict_quant_decisions) as decisions,
  (select count(*) from nexus.quant_ict_quant_decisions where decision_status='ACCEPTED') as accepted,
  (select count(*) from nexus.quant_ict_quant_decisions where decision_status='REJECTED') as rejected;
select id, symbol, timeframe, status, bias, confluence_score, closed_candle_at
from nexus.quant_ict_scan_results order by id desc limit 5;
select d.id, d.decision_status, d.reason_codes, d.notional_usd, d.quantity, d.ict_result_id, d.quant_task_id
from nexus.quant_ict_quant_decisions d order by d.created_at desc limit 5;
