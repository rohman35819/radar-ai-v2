-- Disposable PostgreSQL smoke: real division execution results, escalation, health, fan-out and routines.
begin;
do $$
declare v_owner constant text:='smoke-owner-0010';
 v_route jsonb; v_task uuid; v_row nexus.tasks%rowtype; v_result jsonb; v_msg uuid;
 v_escalation uuid; v_health jsonb; v_multi jsonb; v_report jsonb; v_routine uuid;
begin
 insert into nexus.conversations(id,owner_subject,title,status) values(gen_random_uuid(),v_owner,'execution smoke','active');
 -- Test-only approval fixture; production migration leaves new division agents proposed.
 update nexus.agents set status='approved' where division_code in ('01','05','06','07') and status='proposed';
 perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
  'execution-smoke','division execution smoke');

 -- One real task: claim, start, persist a structured result, message NEXUS, finish.
 v_route:=public.nexus_orchestrate(v_owner,'audit testing dan regresi QA',50::smallint);
 if v_route->>'status'<>'ROUTED' then raise exception 'orchestrate failed: %',v_route::text; end if;
 v_task:=(v_route->>'task_id')::uuid;
 select * into v_row from public.nexus_claim_task('division-smoke-worker',90);
 if not found or v_row.id<>v_task then raise exception 'execution task claim failed'; end if;
 if not public.nexus_start_task(v_task,'division-smoke-worker',v_row.fencing_token,90) then
  raise exception 'execution task start failed'; end if;
 if not public.nexus_save_task_result(v_task,'division-smoke-worker',v_row.fencing_token,'05',
  'EXECUTED_PROPOSAL','Divisi 05: 2 verified observations; 0 blockers.',
  '{"schema_version":"division-execution.v1","findings":[{"code":"REGISTRY_COVERAGE","severity":"info"}]}'::jsonb) then
  raise exception 'task result persist failed'; end if;
 v_result:=public.nexus_get_task_result(v_owner,v_task);
 if v_result->>'status'<>'EXECUTED_PROPOSAL' or v_result->>'division_code'<>'05' then
  raise exception 'task result read failed'; end if;
 -- First-wins: a second save must not replace the original result.
 if not public.nexus_save_task_result(v_task,'division-smoke-worker',v_row.fencing_token,'05',
  'EXECUTION_FAILED','duplicate attempt','{"duplicate":true}'::jsonb) then
  raise exception 'second result save should keep lease valid'; end if;
 if (public.nexus_get_task_result(v_owner,v_task)->>'status')<>'EXECUTED_PROPOSAL' then
  raise exception 'first-wins result contract failed'; end if;
 select id into v_msg from nexus.agent_messages where task_id=v_task and message_type='result' limit 1;
 if v_msg is null then
  v_msg:=public.nexus_agent_message_send(
   (select id from nexus.agents where division_code='05' and status='approved' limit 1),
   public.nexus_orchestrator_agent_id(),v_task,'result',
   jsonb_build_object('task_id',v_task,'status','EXECUTED_PROPOSAL','mode','OBSERVE_PROPOSE_ONLY'),'smoke-result');
 end if;
 if v_msg is null then raise exception 'result message missing'; end if;

 -- Escalation must happen while the worker still owns the lease.
 v_escalation:=public.nexus_escalate(v_task,'division-smoke-worker',v_row.fencing_token,
  'Smoke escalation: perlu keputusan BOS','warning');
 if v_escalation is null then raise exception 'escalation create failed'; end if;
 if not exists(select 1 from public.nexus_escalations(v_owner,50) where id=v_escalation) then
  raise exception 'escalation inbox failed'; end if;
 if not public.nexus_escalation_resolve(v_owner,v_escalation,'Smoke resolved by BOS') then
  raise exception 'escalation resolve failed'; end if;
 if not public.nexus_finish_task(v_task,'division-smoke-worker',v_row.fencing_token,true,'division.executed:05',null) then
  raise exception 'execution task finish failed'; end if;

 -- Live health and memory statistics.
 v_health:=public.nexus_division_health(v_owner);
 if jsonb_array_length(v_health->'divisions')<>8 then raise exception 'division health coverage failed'; end if;
 if (v_health->'runtime'->>'max_concurrency')::integer<>1
  or (v_health->'runtime'->>'daily_budget_usd')::numeric<>0 then raise exception 'runtime controls health failed'; end if;
 if jsonb_typeof(public.nexus_memory_stats())<>'object'
  or not (public.nexus_memory_stats() ? 'missing_source_revision') then raise exception 'memory stats failed'; end if;

 -- Fan-out to three divisions and consolidated report by correlation id.
 v_multi:=public.nexus_orchestrate_multi(v_owner,'koordinasikan audit keamanan, QA, dan memori proyek',
  array['01','05','07']::text[],20::smallint);
 if v_multi->>'status'<>'FANNED_OUT' or jsonb_array_length(v_multi->'tasks')<>3 then
  raise exception 'multi division fan-out failed: %',v_multi::text; end if;
 v_report:=public.nexus_orchestration_report_by_correlation(v_owner,v_multi->>'correlation_id');
 if v_report->>'status'<>'CONSOLIDATED' or jsonb_array_length(v_report->'tasks')<>3 then
  raise exception 'consolidated report failed'; end if;

 -- Offline routines remain disabled until BOS explicitly enables them.
 if public.nexus_enqueue_routine_health('division-smoke-worker') is not null then
  raise exception 'routine must be disabled by default'; end if;
 if not public.nexus_set_routine_schedule(v_owner,'division-health',true,60) then
  raise exception 'routine enable failed'; end if;
 v_routine:=public.nexus_enqueue_routine_health('division-smoke-worker');
 if v_routine is null then raise exception 'enabled routine did not enqueue'; end if;
 if public.nexus_enqueue_routine_health('division-smoke-worker') is not null then
  raise exception 'routine interval idempotency failed'; end if;

 perform public.nexus_set_routine_schedule(v_owner,'division-health',false,60);
 perform public.nexus_set_runtime_controls(false,true,true,0::smallint,1::smallint,0::numeric,
  'execution-smoke','restore fail-closed controls');
end $$;
rollback;
