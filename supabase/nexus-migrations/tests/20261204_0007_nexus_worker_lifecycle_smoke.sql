-- Disposable PostgreSQL tests for canonical NEXUS Edge worker lifecycle.
begin;
do $$
declare
  v_task nexus.tasks%rowtype;
  v_again nexus.tasks%rowtype;
  v_id uuid;
  v_retry_id uuid;
  v_dead_id uuid;
  v_doc_one uuid;
  v_doc_two uuid;
  v_result boolean;
  v_count integer;
  v_invocation text:=gen_random_uuid()::text;
begin
  perform public.nexus_set_runtime_controls(true,false,false,0::smallint,1::smallint,0::numeric,'worker-lifecycle-smoke','Stage 0 lifecycle smoke');

  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts)
  values('system.healthcheck','worker-lifecycle-smoke','queued',100,'observe','lease-expiry-recovery',2)
  returning id into v_id;

  select * into v_task from public.nexus_claim_task('smoke-worker-a',60);
  if not found or v_task.id<>v_id or v_task.status<>'claimed' or v_task.attempt_count<>1 then
    raise exception 'claim must atomically set claimed status, attempt and lease';
  end if;
  if not public.nexus_start_task(v_task.id,'smoke-worker-a',v_task.fencing_token,60) then
    raise exception 'valid claimed lease did not transition to running';
  end if;
  if not public.nexus_heartbeat_task(v_task.id,'smoke-worker-a',v_task.fencing_token,60) then
    raise exception 'valid running lease heartbeat failed';
  end if;

  update nexus.tasks set lease_expires_at=clock_timestamp()-interval '1 second' where id=v_id;
  if public.nexus_finish_task(v_id,'smoke-worker-a',v_task.fencing_token,true,'must-not-finish',null) then
    raise exception 'expired lease was allowed to finish before reclaim';
  end if;

  -- Expiry recovery is audited and backoff is applied; make it due for deterministic retry test.
  select * into v_again from public.nexus_claim_task('smoke-worker-b',60);
  if found then raise exception 'expired task bypassed retry backoff'; end if;
  update nexus.tasks set available_at=clock_timestamp() where id=v_id and status='queued';
  select * into v_again from public.nexus_claim_task('smoke-worker-b',60);
  if not found or v_again.id<>v_id or v_again.fencing_token<=v_task.fencing_token then
    raise exception 'expired lease was not safely reclaimed with a higher fencing token';
  end if;
  if public.nexus_finish_task(v_id,'smoke-worker-a',v_task.fencing_token,true,'stale-worker',null) then
    raise exception 'stale worker finalized a reclaimed task';
  end if;
  if not public.nexus_start_task(v_again.id,'smoke-worker-b',v_again.fencing_token,60) then
    raise exception 'reclaimed lease could not start';
  end if;
  if not public.nexus_finish_task(v_again.id,'smoke-worker-b',v_again.fencing_token,true,'healthcheck-ok',null) then
    raise exception 'current unexpired worker could not finish';
  end if;
  if (select status from nexus.tasks where id=v_id)<>'succeeded' then raise exception 'successful task was not finalized'; end if;

  -- Failure retries with bounded delay, then dead-letters after max attempts.
  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts)
  values('system.healthcheck','worker-lifecycle-smoke','queued',90,'observe','bounded-retry',2)
  returning id into v_retry_id;
  select * into v_task from public.nexus_claim_task('smoke-retry-worker',60);
  if not found or v_task.id<>v_retry_id then raise exception 'retry task not claimed'; end if;
  if not public.nexus_start_task(v_task.id,'smoke-retry-worker',v_task.fencing_token,60) then raise exception 'retry task start failed'; end if;
  if not public.nexus_finish_task(v_task.id,'smoke-retry-worker',v_task.fencing_token,false,null,'transient failure') then
    raise exception 'first failure did not finalize';
  end if;
  if (select status from nexus.tasks where id=v_retry_id)<>'queued'
     or (select available_at<=clock_timestamp() from nexus.tasks where id=v_retry_id) then
    raise exception 'retry must be queued with future backoff';
  end if;
  -- Divisi 05 finding: assert bounded exponential backoff + jitter band (15..20s on attempt 1).
  if (select extract(epoch from (available_at-clock_timestamp())) from nexus.tasks where id=v_retry_id)
     not between 14 and 21 then
    raise exception 'retry backoff outside pre-registered 15..20s band';
  end if;
  update nexus.tasks set available_at=clock_timestamp() where id=v_retry_id;
  select * into v_task from public.nexus_claim_task('smoke-retry-worker-2',60);
  if not found or v_task.id<>v_retry_id then raise exception 'second attempt not claimed'; end if;
  if not public.nexus_start_task(v_task.id,'smoke-retry-worker-2',v_task.fencing_token,60) then raise exception 'second attempt start failed'; end if;
  if not public.nexus_finish_task(v_task.id,'smoke-retry-worker-2',v_task.fencing_token,false,null,'permanent failure') then
    raise exception 'second failure did not finalize';
  end if;
  if (select status from nexus.tasks where id=v_retry_id)<>'dead_letter' then
    raise exception 'exhausted task did not enter dead letter';
  end if;

  -- An expired lease at the attempt limit is dead-lettered on next claim, not executed again.
  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts)
  values('system.healthcheck','worker-lifecycle-smoke','queued',80,'observe','expired-dead-letter',1)
  returning id into v_dead_id;
  select * into v_task from public.nexus_claim_task('smoke-dead-worker',60);
  if not found or v_task.id<>v_dead_id then raise exception 'dead-letter candidate not claimed'; end if;
  update nexus.tasks set lease_expires_at=clock_timestamp()-interval '1 second' where id=v_dead_id;
  select * into v_again from public.nexus_claim_task('smoke-recovery-worker',60);
  if found then raise exception 'exhausted expired task should not be re-claimed'; end if;
  if (select status from nexus.tasks where id=v_dead_id)<>'dead_letter' then
    raise exception 'exhausted expired lease was not dead-lettered';
  end if;

  -- Stage 1 proposal effects are idempotent across retry/replay of the same task.
  perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,'worker-lifecycle-smoke','Stage 1 idempotency smoke');
  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts,input_ref)
  values('knowledge.ingest','worker-lifecycle-smoke','queued',70,'propose','idempotent-knowledge-effect',2,
    '{"namespace":"shared","title":"worker lifecycle idempotency smoke","content":"A single task may create only one knowledge proposal even if the worker retries.","source_uri":"https://example.invalid/worker-lifecycle-idempotency","source_revision":"smoke-v1","provenance":{"test":"worker-lifecycle"},"sensitivity":"internal"}')
  returning id into v_id;
  select * into v_task from public.nexus_claim_task('smoke-stage1-worker',60);
  if not found or v_task.id<>v_id or v_task.task_type<>'knowledge.ingest' then
    raise exception 'Stage 1 knowledge task was not claimed';
  end if;
  if not public.nexus_start_task(v_task.id,'smoke-stage1-worker',v_task.fencing_token,60) then
    raise exception 'Stage 1 task did not start';
  end if;
  v_doc_one:=public.nexus_ingest_knowledge_task(v_id,'smoke-stage1-worker',v_task.fencing_token,
    'shared','worker lifecycle idempotency smoke',
    'A single task may create only one knowledge proposal even if the worker retries.',
    'https://example.invalid/worker-lifecycle-idempotency','smoke-v1','{"test":"worker-lifecycle"}'::jsonb,'internal');
  v_doc_two:=public.nexus_ingest_knowledge_task(v_id,'smoke-stage1-worker',v_task.fencing_token,
    'shared','worker lifecycle idempotency smoke',
    'A single task may create only one knowledge proposal even if the worker retries.',
    'https://example.invalid/worker-lifecycle-idempotency','smoke-v1','{"test":"worker-lifecycle"}'::jsonb,'internal');
  if v_doc_one is distinct from v_doc_two then raise exception 'task replay created a different proposal id'; end if;
  select count(*) into v_count from nexus.knowledge_documents where id=v_doc_one and approval_status='proposed';
  if v_count<>1 then raise exception 'idempotent proposal effect missing'; end if;
  if not public.nexus_finish_task(v_id,'smoke-stage1-worker',v_task.fencing_token,true,'proposed:'||v_doc_one::text,null) then
    raise exception 'Stage 1 task did not finish';
  end if;

  -- A kill switch set after claim blocks the claimed task from starting.
  perform public.nexus_set_runtime_controls(true,false,false,0::smallint,1::smallint,0::numeric,'worker-lifecycle-smoke','prepare kill-switch start race');
  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts)
  values('system.healthcheck','worker-lifecycle-smoke','queued',60,'observe','kill-switch-start-race',1)
  returning id into v_id;
  select * into v_task from public.nexus_claim_task('smoke-race-worker',60);
  if not found or v_task.id<>v_id then raise exception 'kill-switch race task not claimed'; end if;
  perform public.nexus_set_runtime_controls(false,true,true,0::smallint,1::smallint,0::numeric,'worker-lifecycle-smoke','activate kill switch after claim');
  if public.nexus_start_task(v_id,'smoke-race-worker',v_task.fencing_token,60) then
    raise exception 'kill switch did not block a claimed task from starting';
  end if;
  if (select status from nexus.tasks where id=v_id)<>'claimed' then
    raise exception 'kill switch race changed task state unexpectedly';
  end if;
  perform public.nexus_set_runtime_controls(true,false,false,0::smallint,1::smallint,0::numeric,'worker-lifecycle-smoke','restore Stage 0 after kill-switch test');
  if not public.nexus_start_task(v_id,'smoke-race-worker',v_task.fencing_token,60)
     or not public.nexus_finish_task(v_id,'smoke-race-worker',v_task.fencing_token,true,'healthcheck-ok',null) then
    raise exception 'task could not resume safely after controls restored';
  end if;

  -- Divisi 05 finding: assert task.deadline_expired audit + dead-letter transition.
  v_count:= (select count(*) from nexus.audit_events where action='task.deadline_expired');
  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts,deadline_at)
  values('system.healthcheck','worker-lifecycle-smoke','queued',85,'observe','deadline-expired',1,clock_timestamp()+interval '50 milliseconds')
  returning id into v_id;
  perform pg_sleep(0.1);
  perform public.nexus_claim_task('smoke-deadline-worker',60);
  if (select status from nexus.tasks where id=v_id)<>'dead_letter'
     or (select output_ref from nexus.tasks where id=v_id)<>'task_deadline_expired'
     or (select count(*) from nexus.audit_events where action='task.deadline_expired')<>v_count+1 then
    raise exception 'task.deadline_expired was not audited and dead-lettered';
  end if;

  perform public.nexus_record_worker_tick('smoke-scheduler',v_invocation,'idle',null,'scheduled heartbeat test');
  select count(*) into v_count from nexus.audit_events
   where action='worker.tick' and entity_id=v_invocation and outcome='success';
  if v_count<>1 then raise exception 'worker tick heartbeat was not audited'; end if;

  -- Runtime controls and privilege gates remain authoritative.
  perform public.nexus_set_runtime_controls(false,true,true,0::smallint,1::smallint,0::numeric,'worker-lifecycle-smoke','restore fail-closed state');
  insert into nexus.tasks(task_type,requested_by,status,priority,autonomy_stage,idempotency_key,max_attempts)
  values('system.healthcheck','worker-lifecycle-smoke','queued',100,'observe','kill-switch-deny',1);
  select * into v_task from public.nexus_claim_task('smoke-kill-switch',60);
  if found then raise exception 'kill switch failed to deny claims'; end if;

  if has_function_privilege('anon','public.nexus_start_task(uuid,text,bigint,integer)','EXECUTE')
     or has_function_privilege('authenticated','public.nexus_heartbeat_task(uuid,text,bigint,integer)','EXECUTE')
     or has_function_privilege('anon','public.nexus_record_worker_tick(text,text,text,uuid,text)','EXECUTE')
     or not has_function_privilege('service_role','public.nexus_finish_task(uuid,text,bigint,boolean,text,text)','EXECUTE') then
    raise exception 'worker lifecycle RPC grants are not least-privilege';
  end if;

  select count(*) into v_count from nexus.audit_events
   where action in ('task.claim','task.start','task.heartbeat','task.finish','task.lease_expired','task.finish.denied');
  if v_count<8 then raise exception 'worker lifecycle audit trail is incomplete: %',v_count; end if;
end
$$;
rollback;
