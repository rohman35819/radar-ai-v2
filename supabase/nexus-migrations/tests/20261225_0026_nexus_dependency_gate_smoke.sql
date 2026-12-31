-- DISPOSABLE smoke: task dependency enforcement and cycle prevention.
-- Never apply to production.
begin;

do $dependency_gate$
declare
  v_dep uuid;
  v_child uuid;
  v_blocked uuid;
  v_claimed nexus.tasks%rowtype;
  v_cycle_rejected boolean := false;
begin
  perform public.nexus_set_runtime_controls(
    true, false, false, 0::smallint, 1::smallint, 0::numeric,
    'dependency-smoke', 'Stage 0 dependency gate smoke');

  insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,priority)
  values('system.healthcheck','dependency-smoke','observe','dep-parent',100)
  returning id into v_dep;
  insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,priority)
  values('system.healthcheck','dependency-smoke','observe','dep-child',90)
  returning id into v_child;
  insert into nexus.task_dependencies(task_id,depends_on_task_id) values(v_child,v_dep);

  -- Child must not be claimed before parent succeeds, even at higher claim order.
  select * into v_claimed from public.nexus_claim_task('dependency-worker',90);
  if not found or v_claimed.id <> v_dep then raise exception 'dependency gate did not block child'; end if;
  if not public.nexus_start_task(v_dep,'dependency-worker',v_claimed.fencing_token,90)
     or not public.nexus_finish_task(v_dep,'dependency-worker',v_claimed.fencing_token,true,'parent-ok',null) then
    raise exception 'parent task could not finalize';
  end if;

  select * into v_claimed from public.nexus_claim_task('dependency-worker',90);
  if not found or v_claimed.id <> v_child then raise exception 'child not released after parent succeeded'; end if;
  if not public.nexus_start_task(v_child,'dependency-worker',v_claimed.fencing_token,90)
     or not public.nexus_finish_task(v_child,'dependency-worker',v_claimed.fencing_token,true,'child-ok',null) then
    raise exception 'child task could not finalize';
  end if;

  -- Failed/dead-letter dependency must keep dependent blocked.
  insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,priority,max_attempts)
  values('system.healthcheck','dependency-smoke','observe','dep-failed-parent',80,1)
  returning id into v_dep;
  insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,priority)
  values('system.healthcheck','dependency-smoke','observe','dep-failed-child',79)
  returning id into v_child;
  insert into nexus.task_dependencies(task_id,depends_on_task_id) values(v_child,v_dep);
  select * into v_claimed from public.nexus_claim_task('dependency-worker',90);
  if not found or v_claimed.id <> v_dep then raise exception 'failed-dependency fixture not claimed'; end if;
  if not public.nexus_start_task(v_dep,'dependency-worker',v_claimed.fencing_token,90)
     or not public.nexus_finish_task(v_dep,'dependency-worker',v_claimed.fencing_token,false,null,'parent failed') then
    raise exception 'failed parent did not dead-letter';
  end if;
  select * into v_claimed from public.nexus_claim_task('dependency-worker',90);
  if found and v_claimed.id = v_child then raise exception 'child claimed despite dead-letter parent'; end if;

  -- Cancel the blocked child so the disposable DB has no lingering active queue.
  if not public.nexus_cancel_task(v_child,'dependency-smoke','parent dead-lettered',null) then
    raise exception 'blocked child could not be cancelled';
  end if;

  -- Cycle A -> B -> A must be rejected by trigger.
  insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,priority)
  values('system.healthcheck','dependency-smoke','observe','cycle-a',10),
        ('system.healthcheck','dependency-smoke','observe','cycle-b',9);
  select id into v_dep from nexus.tasks where idempotency_key='cycle-a';
  select id into v_child from nexus.tasks where idempotency_key='cycle-b';
  insert into nexus.task_dependencies(task_id,depends_on_task_id) values(v_child,v_dep);
  begin
    insert into nexus.task_dependencies(task_id,depends_on_task_id) values(v_dep,v_child);
  exception when sqlstate '23514' then v_cycle_rejected := true;
  end;
  if not v_cycle_rejected then raise exception 'dependency cycle was not rejected'; end if;

  perform public.nexus_cancel_task(v_dep,'dependency-smoke','cycle test cleanup',null);
  perform public.nexus_cancel_task(v_child,'dependency-smoke','cycle test cleanup',null);

  -- Divisi 05 finding: child priority 100 > parent priority 1 must NOT bypass gate.
  insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,priority,max_attempts)
  values('system.healthcheck','dependency-smoke','observe','prio-parent',1,1),
        ('system.healthcheck','dependency-smoke','observe','prio-child',100,1);
  select id into v_dep from nexus.tasks where idempotency_key='prio-parent';
  select id into v_child from nexus.tasks where idempotency_key='prio-child';
  insert into nexus.task_dependencies(task_id,depends_on_task_id) values(v_child,v_dep);
  select * into v_claimed from public.nexus_claim_task('dependency-worker',90);
  if not found or v_claimed.id<>v_dep then raise exception 'high-priority child bypassed dependency gate (queued parent)'; end if;
  if not public.nexus_start_task(v_dep,'dependency-worker',v_claimed.fencing_token,90)
     or not public.nexus_finish_task(v_dep,'dependency-worker',v_claimed.fencing_token,false,null,'parent failed') then
    raise exception 'prio parent did not dead-letter';
  end if;
  select * into v_claimed from public.nexus_claim_task('dependency-worker',90);
  if found and v_claimed.id=v_child then raise exception 'high-priority child bypassed dependency gate (claimed/dead-letter parent)'; end if;
  perform public.nexus_cancel_task(v_child,'dependency-smoke','prio cleanup',null);

  perform public.nexus_set_runtime_controls(
    false, true, true, 0::smallint, 1::smallint, 0::numeric,
    'dependency-smoke', 'restore fail-closed');
end
$dependency_gate$;

rollback;
