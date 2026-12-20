-- Disposable PostgreSQL smoke for the NEXUS NEURALESE N1 ingress.
begin;
do $$
declare
 v_owner constant text:='neurales-smoke-owner';
 v_envelope jsonb;
 v_result jsonb;
 v_task uuid;
 v_taskrow nexus.tasks%rowtype;
 v_ts text;
begin
 if has_function_privilege('anon','public.nexus_dispatch_neurales(text,jsonb,smallint)','EXECUTE')
   or has_function_privilege('authenticated','public.nexus_dispatch_neurales(text,jsonb,smallint)','EXECUTE')
   or not has_function_privilege('service_role','public.nexus_dispatch_neurales(text,jsonb,smallint)','EXECUTE') then
  raise exception 'NEURALESE ingress privilege boundary failed';
 end if;

 insert into nexus.conversations(id,owner_subject,title,status)
 values(gen_random_uuid(),v_owner,'NEURALESE ingress smoke','active');

 perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
  'neurales-smoke','NEURALESE N1 orchestration ingress smoke');

 v_ts:=to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
 v_envelope:=jsonb_build_object(
  'v','N1','id','smoke-message-1','ts',v_ts,'src','nexus',
  'dst','nexus-orchestrator','kind','REQ','op','TASK.SUBMIT',
  'cid','neurales-smoke-correlation','ttl_ms',30000,
  'body',jsonb_build_object('goal','quant analyze BTCUSDT H1')
 );
 v_result:=public.nexus_dispatch_neurales(v_owner,v_envelope,0::smallint);
 if v_result->>'status'<>'ROUTED'
   or v_result->>'division_code'<>'04'
   or v_result->>'protocol'<>'NEURALESE_N1'
   or v_result->>'message_id'<>'smoke-message-1' then
  raise exception 'N1 orchestration dispatch failed: %',v_result::text;
 end if;
 v_task:=(v_result->>'task_id')::uuid;
 select * into v_taskrow from nexus.tasks where id=v_task;
 if v_taskrow.status<>'queued' or v_taskrow.task_type<>'quant.analyze'
   or v_taskrow.autonomy_stage<>'propose' or v_taskrow.assigned_agent_id is null then
  raise exception 'N1 ingress did not preserve the approved Quant proposal-only queue contract';
 end if;

 -- The database rejects a forged sender before routing.
 v_envelope:=jsonb_set(v_envelope,'{src}','"untrusted-client"'::jsonb);
 begin
  perform public.nexus_dispatch_neurales(v_owner,v_envelope,0::smallint);
  raise exception 'forged NEURALESE source was accepted';
 exception when sqlstate '22023' then
  null;
 end;

 -- The database rejects expired messages before routing.
 v_envelope:=jsonb_set(v_envelope,'{src}','"nexus"'::jsonb);
 v_envelope:=jsonb_set(v_envelope,'{ts}',to_jsonb(to_char(
  (clock_timestamp()-interval '2 minutes') at time zone 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
 begin
  perform public.nexus_dispatch_neurales(v_owner,v_envelope,0::smallint);
  raise exception 'expired NEURALESE message was accepted';
 exception when sqlstate '22023' then
  null;
 end;

 -- Unknown envelope fields fail closed.
 v_envelope:=jsonb_set(v_envelope,'{ts}',to_jsonb(v_ts));
 v_envelope:=v_envelope||jsonb_build_object('secret','must-not-pass');
 begin
  perform public.nexus_dispatch_neurales(v_owner,v_envelope,0::smallint);
  raise exception 'unknown NEURALESE field was accepted';
 exception when sqlstate '22023' then
  null;
 end;
end $$;
rollback;
