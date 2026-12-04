-- Disposable PostgreSQL smoke for the proposal-only Quant agent bridge.
begin;
do $$
declare v_agent nexus.agents%rowtype; v_task uuid; v_row nexus.tasks%rowtype;
begin
 select * into v_agent from nexus.agents where division_code='04' and name='Quant Trading Agent' and version='1.0.0';
 if not found or v_agent.status<>'approved' or v_agent.capability_manifest->>'execute_trade'<>'false'
  or v_agent.capability_manifest->>'withdraw'<>'false' then raise exception 'quant agent registry contract failed'; end if;
 perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,'quant-agent-smoke','proposal-only quant bridge smoke');
 v_task:=public.nexus_enqueue_task('quant.analyze','smoke-test','quant-bridge-smoke-20261204','{"symbol":"BTCUSDT","timeframe":"H1"}',50::smallint);
 select * into v_row from nexus.tasks where id=v_task;
 if v_row.task_type<>'quant.analyze' or v_row.assigned_agent_id is distinct from v_agent.id
  or v_row.autonomy_stage<>'propose' or v_row.status<>'queued' or v_row.max_attempts<>3 or v_row.deadline_at is null then
  raise exception 'quant task admission contract failed'; end if;
 select * into v_row from public.nexus_claim_task('quant-agent-smoke-worker',90);
 if not found or v_row.id<>v_task or v_row.task_type<>'quant.analyze' then raise exception 'quant task claim gate failed'; end if;
 if not public.nexus_start_task(v_task,'quant-agent-smoke-worker',v_row.fencing_token,90) then raise exception 'quant task start failed'; end if;
 if not public.nexus_finish_task(v_task,'quant-agent-smoke-worker',v_row.fencing_token,true,'quant-analysis-smoke',null) then
  raise exception 'quant task finish failed'; end if;
 perform public.nexus_set_runtime_controls(false,true,true,0::smallint,1::smallint,0::numeric,'quant-agent-smoke','restore fail-closed controls');
end $$;
rollback;
