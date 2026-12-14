-- Additive follow-up: allow W1 ICT results into the Quant bridge.
-- W1 is already a valid ICT timeframe and an allowed decision-ledger timeframe;
-- only the enqueue filter omitted it. No threshold, control, grant or safety
-- behavior changes. Disposable/CI migration only; not applied to production.
begin;
create or replace function public.nexus_enqueue_due_ict_quant_tasks(p_now timestamptz default null)
returns jsonb
language plpgsql security definer set search_path=pg_catalog,nexus
as $fn$
declare
  v_now timestamptz := coalesce(p_now,clock_timestamp());
  v_controls nexus.runtime_controls%rowtype;
  v_agent nexus.agents%rowtype;
  v_signal record;
  v_key text;
  v_input text;
  v_task_id uuid;
  v_active integer;
  v_enqueued integer := 0;
  v_existing integer := 0;
  v_decided integer := 0;
  v_backpressure integer := 0;
begin
  if p_now is not null and abs(extract(epoch from (clock_timestamp()-p_now)))>900 then
    raise exception 'scheduler timestamp outside allowed test window' using errcode='22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('nexus.quant.ict.quant.bridge',0)) then
    return jsonb_build_object('status','busy','enqueued',0,'reason','scheduler_lock_held');
  end if;

  select * into v_controls from nexus.runtime_controls where id=true;
  if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
    or v_controls.daily_budget_usd is distinct from 0::numeric
    or v_controls.max_concurrency<>1 or v_controls.autonomy_stage<>1 then
    return jsonb_build_object('status','blocked','enqueued',0,'reason','runtime_controls_denied');
  end if;

  select * into v_agent from nexus.agents
   where division_code='04' and name='Quant Trading Agent' and status='approved'
     and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1')
     and capability_manifest->>'read_public_market'='true'
     and capability_manifest->>'run_quant_engine'='true'
     and capability_manifest->>'propose_signal'='true'
     and capability_manifest->>'read_private_account'='false'
     and capability_manifest->>'paper_trade'='false'
     and capability_manifest->>'execute_trade'='false'
     and capability_manifest->>'withdraw'='false'
   order by updated_at desc limit 1;
  if not found then
    return jsonb_build_object('status','blocked','enqueued',0,'reason','quant_agent_not_approved_proposal_only');
  end if;

  select count(*) into v_active from nexus.tasks
   where task_type in ('quant.analyze','quant.universe_scan')
     and status in ('queued','claimed','running');
  for v_signal in
    select latest.*
    from (
      select distinct on (r.symbol,r.timeframe)
        r.id,r.symbol,r.timeframe,r.status,r.bias,r.confluence_score,
        r.setup_types,r.closed_candle_at,r.created_at,s.scanned_at
      from nexus.quant_ict_scan_results r
      join nexus.quant_ict_scans s on s.id=r.scan_id
      where s.scanned_at>v_now-interval '14 days'
      order by r.symbol,r.timeframe,s.scanned_at desc,r.created_at desc,r.id desc
    ) latest
    where latest.status='SIGNAL_READY'
      and latest.timeframe in ('M5','M15','M30','H1','H4','D1','W1')
      and latest.closed_candle_at is not null
      and latest.closed_candle_at<=v_now
      and v_now-latest.closed_candle_at <=
        case latest.timeframe
          when 'M5' then interval '10 minutes'
          when 'M15' then interval '30 minutes'
          when 'M30' then interval '1 hour'
          when 'H1' then interval '2 hours'
          when 'H4' then interval '8 hours'
          when 'D1' then interval '2 days'
          when 'W1' then interval '14 days'
        end
    order by latest.confluence_score desc,latest.closed_candle_at,latest.symbol
  loop
    if exists(select 1 from nexus.quant_ict_quant_decisions d
      where d.symbol=v_signal.symbol and d.timeframe=v_signal.timeframe
        and d.ict_closed_candle_at is not distinct from v_signal.closed_candle_at
        and d.engine_version='quant-engine-b45-v1') then
      v_decided:=v_decided+1;
      continue;
    end if;
    v_key:='ict-quant:'||v_signal.symbol||':'||v_signal.timeframe||':'
      ||coalesce(floor(extract(epoch from v_signal.closed_candle_at)*1000)::bigint,0)::text
      ||':quant-engine-b45-v1';
    if exists(select 1 from nexus.tasks t
      where t.requested_by='system:ict-quant-bridge' and t.idempotency_key=v_key) then
      v_existing:=v_existing+1;
      continue;
    end if;
    if v_active>=2 then
      v_backpressure:=v_backpressure+1;
      continue;
    end if;
    v_input:=jsonb_build_object(
      'symbol',v_signal.symbol,'timeframe',v_signal.timeframe,
      'ict_result_id',v_signal.id,'ict_bias',v_signal.bias,
      'ict_confluence_score',v_signal.confluence_score,
      'ict_setup_types',v_signal.setup_types,
      'ict_closed_candle_at',v_signal.closed_candle_at,
      'source','nexus.quant.ict.bridge'
    )::text;
    v_task_id:=public.nexus_enqueue_task(
      'quant.analyze','system:ict-quant-bridge',v_key,v_input,10::smallint
    );
    v_enqueued:=v_enqueued+1;
    v_active:=v_active+1;
  end loop;

  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker','nexus-ict-quant-bridge','quant.ict_quant_scheduler.tick',
    'quant_ict_quant_decisions',null,'success',gen_random_uuid()::text,
    jsonb_build_object('enqueued',v_enqueued,'already_queued',v_existing,
      'already_decided',v_decided,'backpressure_skipped',v_backpressure,
      'active_quant_limit',2,'engine_version','quant-engine-b45-v1'));
  return jsonb_build_object('status','ok','enqueued',v_enqueued,
    'already_queued',v_existing,'already_decided',v_decided,
    'backpressure_skipped',v_backpressure,'active_quant_limit',2);
end;
$fn$;

revoke all on function public.nexus_enqueue_due_ict_quant_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_ict_quant_tasks(timestamptz) to service_role;
commit;
