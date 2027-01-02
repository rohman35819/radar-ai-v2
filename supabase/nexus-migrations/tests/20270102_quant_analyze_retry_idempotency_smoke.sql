-- Disposable PostgreSQL smoke for quant.analyze retry, dead-letter and idempotency.
-- Canonical nexus queue only; transaction always rolls back. No production access.
begin;
do $$
declare
 v_task uuid;
 v_dup uuid;
 v_row nexus.tasks%rowtype;
 v_error text := 'quant_agent_execution_failed:PUBLIC_MARKET_DATA_UNAVAILABLE';
 v_attempt integer;
begin
 perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,'quant-retry-smoke','quant.analyze retry smoke');

 v_task:=public.nexus_enqueue_task('quant.analyze','quant-retry-smoke','quant-m5-retry-smoke-20270102',
   '{"symbol":"BTCUSDT","timeframe":"M5"}',50::smallint);
 v_dup:=public.nexus_enqueue_task('quant.analyze','quant-retry-smoke','quant-m5-retry-smoke-20270102',
   '{"symbol":"BTCUSDT","timeframe":"M5"}',50::smallint);
 if v_task is null or v_dup is distinct from v_task then
   raise exception 'duplicate quant.analyze task was not deduplicated';
 end if;

 for v_attempt in 1..3 loop
   if v_attempt > 1 then
     update nexus.tasks set available_at=now() where id=v_task;
   end if;
   select * into v_row from public.nexus_claim_task('quant-retry-smoke-worker',90);
   if not found or v_row.id<>v_task or v_row.task_type<>'quant.analyze' then
     raise exception 'quant.analyze claim failed on attempt %', v_attempt;
   end if;
   if not public.nexus_start_task(v_task,'quant-retry-smoke-worker',v_row.fencing_token,90) then
     raise exception 'quant.analyze start failed on attempt %', v_attempt;
   end if;
   if not public.nexus_finish_task(v_task,'quant-retry-smoke-worker',v_row.fencing_token,false,null,v_error) then
     raise exception 'quant.analyze finish failed on attempt %', v_attempt;
   end if;
   select * into v_row from nexus.tasks where id=v_task;
   if v_row.output_ref<>v_error or v_row.attempt_count<>v_attempt then
     raise exception 'upstream reason or attempt count lost on attempt %', v_attempt;
   end if;
   if v_attempt < 3 then
     if v_row.status<>'queued' or v_row.available_at<=now() then
       raise exception 'safe retry requeue failed on attempt %', v_attempt;
     end if;
   else
     if v_row.status<>'dead_letter' then
       raise exception 'dead_letter transition failed after max_attempts';
     end if;
   end if;
 end loop;

 begin
   perform public.nexus_enqueue_task('unknown.task_type','quant-retry-smoke','quant-retry-bad-type',
     '{}',50::smallint);
   raise exception 'task_type_not_allowed gate missing';
 exception when raise_exception then
   if sqlerrm <> 'task type not allowlisted' then raise; end if;
 end;

 perform public.nexus_set_runtime_controls(false,true,true,0::smallint,1::smallint,0::numeric,'quant-retry-smoke','restore fail-closed controls');
end $$;
rollback;
select 'QUANT_RETRY_DEAD_LETTER_IDEMPOTENCY_OK' as result;
