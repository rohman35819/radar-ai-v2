-- Disposable PostgreSQL smoke for the proposal-only Quant agent bridge.
do $$
declare v_agent nexus.agents%rowtype; v_task uuid; v_row nexus.tasks%rowtype;
begin
 select * into v_agent from nexus.agents where division_code='04' and name='Quant Trading Agent' and version='1.0.0';
 if not found or v_agent.status<>'approved' or v_agent.capability_manifest->>'execute_trade'<>'false'
   or v_agent.capability_manifest->>'withdraw'<>'false' then raise exception 'quant agent registry contract failed'; end if;
 if not exists(select 1 from nexus.runtime_controls where id=true and autonomy_stage=1
   and worker_enabled and not paused and not kill_switch and daily_budget_usd=0 and max_concurrency=1) then
   raise exception 'proposal-only runtime controls contract failed'; end if;
 v_task:=public.nexus_enqueue_task('quant.analyze','smoke-test','quant-bridge-smoke-20261204',
   '{"symbol":"BTCUSDT","timeframe":"H1"}',50);
 select * into v_row from nexus.tasks where id=v_task;
 if v_row.task_type<>'quant.analyze' or v_row.assigned_agent_id is distinct from v_agent.id
   or v_row.autonomy_stage<>'propose' or v_row.status<>'queued' or v_row.max_attempts<>3
   or v_row.deadline_at is null then raise exception 'quant task admission contract failed'; end if;
end $$;
