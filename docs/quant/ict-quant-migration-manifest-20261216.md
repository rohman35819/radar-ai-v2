# ICT → Quant → Risk → Proposal migration manifest — 16 December 2026

Verifiable manifest for Hambatan 1. Hashes are SHA-256 of the exact file bytes on
`develop` commit `8fa5aa1363925c58b72875b1bf458b5bb86198f9` (merge of PR #435).
These files are NOT applied to production in this task.

| Order | File | Lines | SHA-256 |
|---|---|---:|---|
| `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql` | 353 | `ab9c3f0f3d7441512b85f7e037999f1c18dc1b3bbe10f1787d6c4dc24a61c770` |
| `supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql` | 131 | `0114d607bc80cdbc225d2ca7dac9b13829e5da55afdc7c19c806ab1e31ce3aa4` |
| `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql` | 253 | `9dcb6ce2432ba9054b240281d9dd327639f88c8540532e6f56efe6991995c56a` |

Full contents follow verbatim.

## `supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql`

```sql
-- Durable, idempotent ICT -> Quant decision and proposal ledger.
-- Proposal-only: no paper, Testnet, exchange order, account or withdrawal path.
begin;

create table nexus.quant_ict_quant_decisions (
  id uuid primary key default gen_random_uuid(),
  ict_result_id bigint not null references nexus.quant_ict_scan_results(id) on delete restrict,
  quant_task_id uuid not null references nexus.tasks(id) on delete restrict,
  engine_version text not null check (engine_version ~ '^[a-z0-9._-]{1,64}$'),
  idempotency_key text not null unique check (idempotency_key ~ '^ict-quant:[A-Z0-9]{2,15}USDT:(M5|M15|M30|H1|H4|D1|W1):[0-9]+:[a-z0-9._-]{1,64}$'),
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,15}USDT$'),
  timeframe text not null check (timeframe in ('M5','M15','M30','H1','H4','D1','W1')),
  ict_bias text not null check (ict_bias in ('BULLISH','BEARISH','NEUTRAL')),
  ict_confluence_score smallint not null check (ict_confluence_score between 0 and 100),
  ict_closed_candle_at timestamptz,
  decision_status text not null check (decision_status in ('ACCEPTED','REJECTED')),
  reason_codes text[] not null default '{}'::text[],
  quant_result jsonb not null check (jsonb_typeof(quant_result)='object'),
  trade_plan jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique (ict_result_id,engine_version),
  check (
    (decision_status='ACCEPTED' and cardinality(reason_codes)=0
      and jsonb_typeof(trade_plan)='object')
    or
    (decision_status='REJECTED' and cardinality(reason_codes)>0
      and trade_plan is null)
  )
);
create unique index quant_ict_quant_decisions_candle_uidx
  on nexus.quant_ict_quant_decisions(
    symbol,timeframe,coalesce(ict_closed_candle_at,'-infinity'::timestamptz),engine_version
  );
create index quant_ict_quant_decisions_recent_idx
  on nexus.quant_ict_quant_decisions(symbol,timeframe,created_at desc);
alter table nexus.quant_ict_quant_decisions enable row level security;
alter table nexus.quant_ict_quant_decisions force row level security;
revoke all on table nexus.quant_ict_quant_decisions from public,anon,authenticated,service_role;
comment on table nexus.quant_ict_quant_decisions is
  'Private append-only ICT-to-Quant proposal/rejection ledger. No execution authority; accessed only through service-role fenced RPCs.';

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
      and latest.timeframe in ('M5','M15','M30','H1','H4','D1')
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
  v_tf interval;
  v_key text;
  v_status text;
  v_id uuid;
  v_existing nexus.quant_ict_quant_decisions%rowtype;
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

  v_signal:=p_quant_result->'signal';
  if jsonb_typeof(v_signal) is distinct from 'object' then v_signal:='{}'::jsonb; end if;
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
  end if;
  if p_quant_result->'safety'->>'orders_created' is distinct from 'false'
    or p_quant_result->'safety'->>'live_trading' is distinct from 'false'
    or p_quant_result->'safety'->>'withdrawal' is distinct from 'false' then
    v_reasons:=array_append(v_reasons,'QUANT_SAFETY_CONTRACT_INVALID');
  end if;

  select coalesce(array_agg(distinct reason order by reason),'{}'::text[])
    into v_reasons from unnest(v_reasons) reason;
  v_status:=case when cardinality(v_reasons)=0 then 'ACCEPTED' else 'REJECTED' end;
  insert into nexus.quant_ict_quant_decisions(
    ict_result_id,quant_task_id,engine_version,idempotency_key,symbol,timeframe,
    ict_bias,ict_confluence_score,ict_closed_candle_at,decision_status,reason_codes,
    quant_result,trade_plan
  ) values (
    p_ict_result_id,p_task_id,p_engine_version,v_key,v_ict.symbol,v_ict.timeframe,
    v_ict.bias,v_ict.confluence_score,v_ict.closed_candle_at,v_status,v_reasons,
    p_quant_result,case when v_status='ACCEPTED' then v_plan else null end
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
      'trade_plan_persisted',v_status='ACCEPTED','proposal_only',true));
  return jsonb_build_object('status','recorded','decision_id',v_id,
    'decision_status',v_status,'reason_codes',to_jsonb(v_reasons),
    'proposal_only',true);
end;
$fn$;

revoke all on function public.nexus_enqueue_due_ict_quant_tasks(timestamptz) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_due_ict_quant_tasks(timestamptz) to service_role;
revoke all on function public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.nexus_record_ict_quant_decision(bigint,uuid,text,bigint,text,jsonb) to service_role;

commit;
```

## `supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql`

```sql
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
```

## `supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql`

```sql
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
```
