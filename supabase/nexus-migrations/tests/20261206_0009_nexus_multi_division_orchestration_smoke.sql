-- Disposable PostgreSQL smoke for NEXUS multi-division orchestration.
begin;
do $$
declare v_owner constant text:='smoke-owner-20261206';
 v_route record; v_task uuid; v_taskrow nexus.tasks%rowtype; v_msg uuid;
 v_mem uuid; v_found boolean; v_agents integer; v_report jsonb; v_blocked jsonb;
begin
 -- Single-owner guard required by owner-scoped RPCs.
 insert into nexus.conversations(id,owner_subject,title,status)
 values(gen_random_uuid(),v_owner,'orchestration smoke','active');

 select count(distinct division_code) into v_agents
 from nexus.agents where status='proposed' and division_code in ('01','02','03','05','06','07','08');
 if v_agents<>7 then raise exception 'seven new divisions must remain proposed'; end if;
 if not exists(select 1 from nexus.agents where division_code='04' and status='approved') then
  raise exception 'existing Quant agent must remain approved'; end if;
 if exists(select 1 from nexus.agents where division_code in ('01','02','03','05','06','07','08') and status='approved') then
  raise exception 'new division agents must not be auto-approved'; end if;
 select * into v_route from public.nexus_orchestration_route('audit keamanan autentikasi dan rate limit');
 if v_route.division_code<>'01' or v_route.agent_id is not null then
  raise exception 'proposed agent must not be dispatchable'; end if;
 -- Test-only approval fixture; production migration keeps all new agents and charters proposed.
 update nexus.agents set status='approved' where division_code in ('01','02','03','05','06','07','08') and status='proposed';
 update nexus.memory_records set approval_status='approved',approved_by='BOS',approved_at=now(),verified_at=now()
  where source_ref like 'nexus://division-charter/%' or source_ref='nexus://org-charter@2026-12-06';
 if exists(select 1 from nexus.memory_records where source_ref like 'nexus://division-charter/%' and approval_status<>'approved') then
  raise exception 'test fixture failed to approve division charters'; end if;
 if exists(select 1 from nexus.agents
   where capability_manifest->>'merge_code'='true' or capability_manifest->>'deploy'='true'
      or capability_manifest->>'read_secrets'='true' or capability_manifest->>'execute_trade'='true'
      or capability_manifest->>'withdraw'='true' or capability_manifest->>'activate_paid_service'='true') then
  raise exception 'forbidden capability in registry'; end if;

 perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
  'orchestration-smoke','multi-division smoke');

 -- Deterministic routing matrix.
 select * into v_route from public.nexus_orchestration_route('audit keamanan autentikasi dan rate limit');
 if v_route.division_code<>'01' or v_route.task_type<>'division.audit' or v_route.owner_approval_required then
  raise exception 'division 01 routing failed'; end if;
 select * into v_route from public.nexus_orchestration_route('jalankan quant analysis BTCUSDT H1');
 if v_route.division_code<>'04' or v_route.task_type<>'quant.analyze' then
  raise exception 'division 04 quant routing failed'; end if;
 select * into v_route from public.nexus_orchestration_route('perbaiki sidebar dashboard mobile');
 if v_route.division_code<>'02' then raise exception 'division 02 UI routing failed'; end if;
 select * into v_route from public.nexus_orchestration_route('evaluasi kualitas prompt AI Council dan berita');
 if v_route.division_code<>'02' or v_route.confidence<>'high' then
  raise exception 'division 02 intelligence routing failed'; end if;
 select * into v_route from public.nexus_orchestration_route('tarik dana withdrawal ke dompet');
 if not v_route.owner_approval_required then raise exception 'high-risk gate failed'; end if;

 -- Safe dispatch creates a task plus a handoff message.
 v_report:=public.nexus_orchestrate(v_owner,'audit keamanan autentikasi dan rate limit',50::smallint);
 if v_report->>'status'<>'ROUTED' or v_report->>'division_code'<>'01' then
  raise exception 'orchestration dispatch failed: %', v_report::text; end if;
 v_task:=(v_report->>'task_id')::uuid;
 select * into v_taskrow from nexus.tasks where id=v_task;
 if v_taskrow.status<>'queued' or v_taskrow.autonomy_stage<>'propose'
  or v_taskrow.assigned_agent_id is null then raise exception 'orchestrated task contract failed'; end if;
 if not exists(select 1 from nexus.agent_messages where task_id=v_task and message_type='handoff') then
  raise exception 'orchestration handoff missing'; end if;

 -- High-risk goal is blocked before enqueue.
 v_blocked:=public.nexus_orchestrate(v_owner,'tarik dana withdrawal sekarang');
 if v_blocked->>'status'<>'BLOCKED_OWNER_APPROVAL_REQUIRED' then
  raise exception 'high-risk orchestration was not blocked'; end if;

 -- Division-scoped memory: write, approve, read own + shared; no cross-division leakage.
 v_mem:=public.nexus_division_memory_propose(v_owner,'03','tool_note','Smoke catatan exchange read-only',
  'nexus://smoke/exchange/03','1','internal');
 if v_mem is null or not public.nexus_approve_memory(v_mem,'BOS') then
  raise exception 'division memory propose/approve failed'; end if;
 select exists(select 1 from public.nexus_retrieve_division_memory(v_owner,'03','exchange',5)) into v_found;
 if not v_found then raise exception 'division 03 memory retrieval failed'; end if;
 select exists(select 1 from public.nexus_retrieve_division_memory(v_owner,'01','exchange',5)
   where source_ref='nexus://smoke/exchange/03') into v_found;
 if v_found then raise exception 'cross-division memory leaked'; end if;
 select exists(select 1 from public.nexus_retrieve_division_memory(v_owner,'01','Security',5)
   where scope_id='div-01') into v_found;
 if not v_found then raise exception 'division 01 charter missing'; end if;

 -- Agent messages are readable by BOS and can be forwarded through the queue.
 select id into v_msg from nexus.agent_messages where task_id=v_task and message_type='handoff' limit 1;
 if v_msg is null or not exists(select 1 from public.nexus_agent_messages(v_owner,v_task,50)) then
  raise exception 'agent message inbox failed'; end if;
 if not public.nexus_agent_message_ack(v_owner,v_msg,'BOS','acknowledged','smoke ack') then
  raise exception 'agent message ack failed'; end if;

 select id into v_msg from nexus.agents where division_code='05' and status='approved' limit 1;
 if (public.nexus_task_forward(v_owner,v_task,v_msg,'QA smoke review')->>'status')<>'FORWARDED' then
  raise exception 'task forward failed'; end if;

 -- The worker can claim and finalize the orchestration handoff as propose-only.
 select * into v_taskrow from public.nexus_claim_task('orchestration-smoke-worker',90);
 if not found or v_taskrow.id<>v_task or v_taskrow.task_type<>'division.audit' then
  raise exception 'orchestration task claim gate failed'; end if;
 if not public.nexus_start_task(v_task,'orchestration-smoke-worker',v_taskrow.fencing_token,90) then
  raise exception 'orchestration task start failed'; end if;
 if not public.nexus_finish_task(v_task,'orchestration-smoke-worker',v_taskrow.fencing_token,true,
  'division.route:01|division.audit|OBSERVE_PROPOSE_ONLY',null) then
  raise exception 'orchestration task finish failed'; end if;

 v_report:=public.nexus_orchestration_report(v_owner,v_task);
 if v_report->>'status'<>'REPORT' or jsonb_array_length(v_report->'messages')<1 then
  raise exception 'orchestration report failed'; end if;

 perform public.nexus_set_runtime_controls(false,true,true,0::smallint,1::smallint,0::numeric,
  'orchestration-smoke','restore fail-closed controls');
end $$;
rollback;
