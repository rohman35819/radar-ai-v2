-- Additive, observe/propose-only evaluation layer for NEXUS division execution.
-- Uses the existing private nexus.evaluations table; no new table, no agent
-- promotion, no permission change, no production activation.
begin;

create or replace function public.nexus_record_task_evaluation(
 p_task_id uuid,
 p_worker text,
 p_fencing_token bigint,
 p_evaluator text,
 p_rubric_version text,
 p_score jsonb,
 p_verdict text,
 p_evidence_ref text
) returns boolean
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare
  v_task nexus.tasks%rowtype;
  v_result_status text;
begin
  if p_worker is null or char_length(p_worker) not between 1 and 128
     or p_fencing_token is null or p_fencing_token < 0
     or p_evaluator is distinct from 'division-worker-v1'
     or p_rubric_version is distinct from 'division-execution-v1'
     or jsonb_typeof(p_score) is distinct from 'object'
     or octet_length(p_score::text) > 2048
     or p_verdict not in ('pass','fail','inconclusive')
     or p_evidence_ref is null or char_length(p_evidence_ref) not between 1 and 240 then
    raise exception 'invalid task evaluation' using errcode = '22023';
  end if;

  select * into v_task from nexus.tasks
  where id = p_task_id and status in ('claimed','running') and lease_owner = p_worker
    and fencing_token = p_fencing_token and lease_expires_at > clock_timestamp()
  for update;
  if not found then return false; end if;

  select status into v_result_status from nexus.task_results where task_id = p_task_id;
  if v_result_status is null then return false; end if;

  -- Verdict is constrained by the already-persisted execution status; the
  -- worker cannot declare an arbitrary outcome for its own task.
  if (v_result_status = 'INSUFFICIENT_DATA' and p_verdict <> 'inconclusive')
     or (v_result_status = 'EXECUTION_FAILED' and p_verdict <> 'fail')
     or (v_result_status = 'EXECUTED_PROPOSAL' and p_verdict = 'fail') then
    raise exception 'evaluation verdict conflicts with persisted task result' using errcode = '23514';
  end if;

  insert into nexus.evaluations
    (agent_id, task_id, evaluator, rubric_version, score, verdict, evidence_ref)
  values
    (v_task.assigned_agent_id, p_task_id, p_evaluator, p_rubric_version, p_score, p_verdict, p_evidence_ref)
  on conflict do nothing;

  insert into nexus.audit_events
    (actor_type, actor_id, action, entity_type, entity_id, outcome, correlation_id, metadata)
  values
    ('agent', p_worker, 'task.evaluation_recorded', 'task', p_task_id::text, 'success',
     gen_random_uuid()::text,
     jsonb_build_object('verdict', p_verdict, 'rubric_version', p_rubric_version,
                        'fencing_token', p_fencing_token, 'evaluator', p_evaluator));
  return true;
end;
$fn$;

create or replace function public.nexus_task_evaluations(
 p_owner_subject text,
 p_task_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, nexus
as $fn$
declare v_result jsonb;
begin
  if p_owner_subject is null or char_length(p_owner_subject) not between 1 and 128 then
    raise exception 'invalid owner' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'agent_id', e.agent_id,
    'task_id', e.task_id,
    'evaluator', e.evaluator,
    'rubric_version', e.rubric_version,
    'score', e.score,
    'verdict', e.verdict,
    'evidence_ref', e.evidence_ref,
    'created_at', e.created_at
  ) order by e.created_at desc), '[]'::jsonb) into v_result
  from nexus.evaluations e
  join nexus.tasks t on t.id = e.task_id
  where e.task_id = p_task_id and t.requested_by = p_owner_subject;
  return v_result;
end;
$fn$;

create or replace function public.nexus_evaluation_report_by_correlation(
 p_owner_subject text,
 p_correlation_id text
) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, nexus
as $fn$
declare v_result jsonb;
begin
  if p_owner_subject is null or char_length(p_owner_subject) not between 1 and 128
     or p_correlation_id is null or char_length(p_correlation_id) not between 1 and 128 then
    raise exception 'invalid evaluation report scope' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'task_id', e.task_id,
    'division_code', t.input_ref::jsonb->>'division_code',
    'evaluator', e.evaluator,
    'rubric_version', e.rubric_version,
    'score', e.score,
    'verdict', e.verdict,
    'evidence_ref', e.evidence_ref,
    'created_at', e.created_at
  ) order by e.created_at), '[]'::jsonb) into v_result
  from nexus.evaluations e
  join nexus.tasks t on t.id = e.task_id
  where t.requested_by = p_owner_subject
    and t.input_ref::jsonb->>'correlation_id' = p_correlation_id;
  return jsonb_build_object(
    'status', 'EVALUATIONS_SCOPED',
    'correlation_id', p_correlation_id,
    'scope', 'OWNER_ONLY',
    'evaluations', v_result,
    'execution_mode', 'OBSERVE_PROPOSE_ONLY'
  );
end;
$fn$;

revoke all on function public.nexus_record_task_evaluation(uuid,text,bigint,text,text,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.nexus_record_task_evaluation(uuid,text,bigint,text,text,jsonb,text,text) to service_role;
revoke all on function public.nexus_task_evaluations(text,uuid) from public,anon,authenticated;
grant execute on function public.nexus_task_evaluations(text,uuid) to service_role;
revoke all on function public.nexus_evaluation_report_by_correlation(text,text) from public,anon,authenticated;
grant execute on function public.nexus_evaluation_report_by_correlation(text,text) to service_role;

commit;
