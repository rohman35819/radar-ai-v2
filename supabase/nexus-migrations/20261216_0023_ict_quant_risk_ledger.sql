-- Additive hardening of the ICT -> Quant decision ledger (disposable/CI first).
-- Adds virtual position sizing, formula/market provenance and as-of freshness
-- checks to the existing fenced decision RPC. No threshold, control, capability,
-- RLS/grant or execution path is changed. Proposal-only; no order is possible.
begin;

alter table nexus.quant_ict_quant_decisions
  add column if not exists notional_usd numeric,
  add column if not exists quantity numeric,
  add column if not exists risk_snapshot jsonb;

comment on column nexus.quant_ict_quant_decisions.notional_usd is
  'Virtual USD not approved by Risk Engine sizing; capped at 1000 USD of the 10000 USD virtual paper equity. Not a real order.';
comment on column nexus.quant_ict_quant_decisions.quantity is
  'Virtual quantity derived from notional and validated reference entry. Not a real position.';

create or replace function public.nexus_record_ict_quant_decision(
  p_ict_result_id bigint,
  p_task_id uuid,
  p_worker text,
  p_fencing_token bigint,
  p_engine_version text,
  p_quant_result jsonb
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,nexus
as $fn$
declare
  v_task nexus.tasks%rowtype;
  v_ict nexus.quant_ict_scan_results%rowtype;
  v_agent nexus.agents%rowtype;
  v_signal jsonb;
  v_plan jsonb;
  v_quality jsonb;
  v_market jsonb;
  v_expected text;
  v_direction text;
  v_reasons text[] := '{}'::text[];
  v_entry numeric;
  v_stop numeric;
  v_tp1 numeric;
  v_tp2 numeric;
  v_tp3 numeric;
  v_rr1 numeric;
  v_rr2 numeric;
  v_rr3 numeric;
  v_notional numeric;
  v_quantity numeric;
  v_source text;
  v_as_of timestamptz;
  v_tf interval;
  v_key text;
  v_status text;
  v_id uuid;
  v_existing nexus.quant_ict_quant_decisions%rowtype;
  v_risk_snapshot jsonb;
begin
  if p_ict_result_id is null or p_ict_result_id<=0
    or p_task_id is null
    or p_worker is null or length(trim(p_worker)) not between 1 and 128
    or p_fencing_token is null or p_fencing_token<1
    or p_engine_version is null or p_engine_version !~ '^[a-z0-9._-]{1,64}$'
    or jsonb_typeof(p_quant_result) is distinct from 'object' then
    raise exception 'ICT Quant decision input invalid' using errcode='22023';
  end if;

  select t.* into v_task
  from nexus.tasks t join nexus.agents a on a.id=t.assigned_agent_id
  where t.id=p_task_id and t.task_type='quant.analyze' and t.autonomy_stage='propose'
    and t.status='running' and t.lease_owner=p_worker
    and t.fencing_token=p_fencing_token and t.lease_expires_at>clock_timestamp()
    and (t.input_ref::jsonb->>'ict_result_id')=p_ict_result_id::text
    and a.division_code='04' and a.name='Quant Trading Agent' and a.status='approved'
    and a.capability_manifest->>'read_public_market'='true'
    and a.capability_manifest->>'run_quant_engine'='true'
    and a.capability_manifest->>'propose_signal'='true'
    and a.capability_manifest->>'read_private_account'='false'
    and a.capability_manifest->>'paper_trade'='false'
    and a.capability_manifest->>'execute_trade'='false'
    and a.capability_manifest->>'withdraw'='false'
  for update of t;
  if not found then raise exception 'ICT Quant task lease or agent invalid' using errcode='42501'; end if;

  select * into v_ict from nexus.quant_ict_scan_results where id=p_ict_result_id;
  if not found then raise exception 'ICT result not found' using errcode='P0002'; end if;

  v_key:='ict-quant:'||v_ict.symbol||':'||v_ict.timeframe||':'
    ||coalesce(floor(extract(epoch from v_ict.closed_candle_at)*1000)::bigint,0)::text
    ||':'||p_engine_version;
  select * into v_existing from nexus.quant_ict_quant_decisions
   where idempotency_key=v_key or (
     symbol=v_ict.symbol and timeframe=v_ict.timeframe
     and ict_closed_candle_at is not distinct from v_ict.closed_candle_at
     and engine_version=p_engine_version
   )
   order by created_at asc limit 1;
  if found then
    return jsonb_build_object('status','existing','decision_id',v_existing.id,
      'decision_status',v_existing.decision_status,'reason_codes',to_jsonb(v_existing.reason_codes),
      'proposal_only',true);
  end if;

  v_expected:=case v_ict.bias when 'BULLISH' then 'LONG' when 'BEARISH' then 'SHORT' else 'NEUTRAL' end;
  if v_ict.status<>'SIGNAL_READY' then v_reasons:=array_append(v_reasons,'ICT_SIGNAL_NOT_READY'); end if;
  if v_expected='NEUTRAL' then v_reasons:=array_append(v_reasons,'ICT_DIRECTION_NEUTRAL'); end if;
  v_tf:=case v_ict.timeframe
    when 'M5' then interval '5 minutes' when 'M15' then interval '15 minutes'
    when 'M30' then interval '30 minutes' when 'H1' then interval '1 hour'
    when 'H4' then interval '4 hours' when 'D1' then interval '1 day'
    when 'W1' then interval '7 days' else null end;
  if v_ict.closed_candle_at is null or v_ict.closed_candle_at>clock_timestamp()
    or v_tf is null or clock_timestamp()-v_ict.closed_candle_at>v_tf*2 then
    v_reasons:=array_append(v_reasons,'ICT_CANDLE_STALE_OR_NOT_CLOSED');
  end if;
  if p_quant_result->>'status'<>'analysis_complete' then
    v_reasons:=array_append(v_reasons,'QUANT_ANALYSIS_INCOMPLETE');
  end if;

  v_source:=coalesce(p_quant_result->>'source','');
  if v_source !~ '^[a-z0-9._:-]{3,64}$' then
    v_reasons:=array_append(v_reasons,'QUANT_PROVENANCE_INVALID');
  end if;
  begin
    v_as_of:=(p_quant_result->>'as_of')::timestamptz;
  exception when others then
    v_as_of:=null;
  end;
  if v_as_of is null or v_as_of>clock_timestamp()+interval '1 minute'
    or clock_timestamp()-v_as_of>v_tf*2 then
    v_reasons:=array_append(v_reasons,'QUANT_AS_OF_STALE');
  end if;

  v_signal:=p_quant_result->'signal';
  if jsonb_typeof(v_signal) is distinct from 'object' then v_signal:='{}'::jsonb; end if;
  v_quality:=coalesce(v_signal->'formula_quality',p_quant_result->'snapshot'->'formula_quality','{}'::jsonb);
  if coalesce((v_quality->>'coverage_pass')::boolean,false) is not true then
    v_reasons:=array_append(v_reasons,'QUANT_FORMULA_COVERAGE_INVALID');
  end if;
  v_market:=coalesce(v_signal->'market_quality',p_quant_result->'snapshot'->'market_quality','{}'::jsonb);
  if coalesce((v_market->>'data_fresh')::boolean,false) is not true then
    v_reasons:=array_append(v_reasons,'QUANT_MARKET_DATA_STALE');
  end if;

  v_direction:=coalesce(v_signal->>'direction','NEUTRAL');
  if v_direction not in ('LONG','SHORT') then
    v_reasons:=array_append(v_reasons,'QUANT_DIRECTION_NOT_CONFIRMED');
  elsif v_direction<>v_expected then
    v_reasons:=array_append(v_reasons,'ICT_QUANT_DIRECTION_MISMATCH');
  end if;
  if v_signal->>'signal_state' is distinct from 'SIGNAL_READY' then
    v_reasons:=array_append(v_reasons,'QUANT_RISK_OR_QUALITY_GATES_REJECTED');
  end if;
  if jsonb_typeof(v_signal->'blockers')='array' then
    v_reasons:=v_reasons || array(
      select 'QUANT_BLOCKER_'||left(value,96)
      from jsonb_array_elements_text(v_signal->'blockers') b(value)
    );
  end if;
  v_plan:=coalesce(v_signal->'trade_plan',p_quant_result->'proposal');
  if jsonb_typeof(v_plan) is distinct from 'object' then
    v_reasons:=array_append(v_reasons,'QUANT_TRADE_PLAN_MISSING');
  else
    v_entry:=case when v_plan->>'reference_entry' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'reference_entry')::numeric end;
    v_stop:=case when v_plan->>'stop_loss' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'stop_loss')::numeric end;
    v_tp1:=case when v_plan->>'tp1' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'tp1')::numeric end;
    v_tp2:=case when v_plan->>'tp2' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'tp2')::numeric end;
    v_tp3:=case when v_plan->>'tp3' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'tp3')::numeric end;
    if v_entry is null or v_stop is null or v_tp1 is null or v_tp2 is null or v_tp3 is null
      or least(v_entry,v_stop,v_tp1,v_tp2,v_tp3)<=0 then
      v_reasons:=array_append(v_reasons,'TRADE_PLAN_PRICE_INVALID');
    elsif not (
      (v_expected='LONG' and v_stop<v_entry and v_entry<v_tp1 and v_tp1<v_tp2 and v_tp2<v_tp3)
      or (v_expected='SHORT' and v_stop>v_entry and v_entry>v_tp1 and v_tp1>v_tp2 and v_tp2>v_tp3)
    ) then
      v_reasons:=array_append(v_reasons,'TRADE_PLAN_GEOMETRY_INVALID');
    end if;
    v_rr1:=case when v_plan->'risk_reward'->>'tp1' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->'risk_reward'->>'tp1')::numeric end;
    v_rr2:=case when v_plan->'risk_reward'->>'tp2' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->'risk_reward'->>'tp2')::numeric end;
    v_rr3:=case when v_plan->'risk_reward'->>'tp3' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->'risk_reward'->>'tp3')::numeric end;
    if v_rr1 is null or v_rr2 is null or v_rr3 is null or v_rr1<1 or v_rr2<2 or v_rr3<3 then
      v_reasons:=array_append(v_reasons,'TRADE_PLAN_RISK_REWARD_INVALID');
    end if;
    v_notional:=case when v_plan->>'notional_usd' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'notional_usd')::numeric end;
    v_quantity:=case when v_plan->>'quantity' ~ '^[0-9]+([.][0-9]+)?$' then (v_plan->>'quantity')::numeric end;
    if v_notional is null or v_quantity is null or v_notional<=0 or v_quantity<=0 then
      v_reasons:=array_append(v_reasons,'TRADE_PLAN_SIZE_INVALID');
    elsif v_notional>1000 then
      v_reasons:=array_append(v_reasons,'TRADE_PLAN_SIZE_EXCEEDS_VIRTUAL_CAP');
    elsif v_entry is not null and abs(v_quantity*v_entry-v_notional)>greatest(0.01,v_notional*0.001) then
      v_reasons:=array_append(v_reasons,'TRADE_PLAN_SIZE_INCONSISTENT');
    end if;
  end if;
  if p_quant_result->'safety'->>'orders_created' is distinct from 'false'
    or p_quant_result->'safety'->>'live_trading' is distinct from 'false'
    or p_quant_result->'safety'->>'withdrawal' is distinct from 'false' then
    v_reasons:=array_append(v_reasons,'QUANT_SAFETY_CONTRACT_INVALID');
  end if;

  select coalesce(array_agg(distinct reason order by reason),'{}'::text[])
    into v_reasons from unnest(v_reasons) reason;
  v_status:=case when cardinality(v_reasons)=0 then 'ACCEPTED' else 'REJECTED' end;
  v_risk_snapshot:=jsonb_build_object(
    'notional_usd',v_notional,'quantity',v_quantity,
    'coverage_pass',coalesce((v_quality->>'coverage_pass')::boolean,false),
    'data_fresh',coalesce((v_market->>'data_fresh')::boolean,false),
    'as_of',v_as_of,'source',v_source,
    'virtual_notional_cap_usd',1000,'proposal_only',true
  );
  insert into nexus.quant_ict_quant_decisions(
    ict_result_id,quant_task_id,engine_version,idempotency_key,symbol,timeframe,
    ict_bias,ict_confluence_score,ict_closed_candle_at,decision_status,reason_codes,
    quant_result,trade_plan,notional_usd,quantity,risk_snapshot
  ) values (
    p_ict_result_id,p_task_id,p_engine_version,v_key,v_ict.symbol,v_ict.timeframe,
    v_ict.bias,v_ict.confluence_score,v_ict.closed_candle_at,v_status,v_reasons,
    p_quant_result,case when v_status='ACCEPTED' then v_plan else null end,
    case when v_status='ACCEPTED' then v_notional else null end,
    case when v_status='ACCEPTED' then v_quantity else null end,
    v_risk_snapshot
  ) on conflict do nothing returning id into v_id;

  if v_id is null then
    select * into v_existing from nexus.quant_ict_quant_decisions
    where idempotency_key=v_key or (
      symbol=v_ict.symbol and timeframe=v_ict.timeframe
      and ict_closed_candle_at is not distinct from v_ict.closed_candle_at
      and engine_version=p_engine_version
    )
    order by created_at asc limit 1;
     if not found then raise exception 'ICT Quant idempotency conflict' using errcode='23505'; end if;
     return jsonb_build_object('status','existing','decision_id',v_existing.id,
       'decision_status',v_existing.decision_status,'reason_codes',to_jsonb(v_existing.reason_codes),
       'proposal_only',true);
  end if;

  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'quant.ict_quant_decision.recorded',
    'quant_ict_quant_decision',v_id::text,
    case when v_status='ACCEPTED' then 'success' else 'denied' end,gen_random_uuid()::text,
    jsonb_build_object('ict_result_id',p_ict_result_id,'quant_task_id',p_task_id,
      'symbol',v_ict.symbol,'timeframe',v_ict.timeframe,'decision_status',v_status,
      'reason_codes',to_jsonb(v_reasons),'engine_version',p_engine_version,
      'trade_plan_persisted',v_status='ACCEPTED','proposal_only',true,
      'notional_usd',case when v_status='ACCEPTED' then v_notional else null end));
  return jsonb_build_object('status','recorded','decision_id',v_id,
    'decision_status',v_status,'reason_codes',to_jsonb(v_reasons),
    'proposal_only',true);
end;
$fn$;

revoke all on function public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb) to service_role;

commit;
