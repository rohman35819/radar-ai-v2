#!/usr/bin/env node
/**
 * Disposable-DB proof of ICT SIGNAL_READY -> Quant task -> Risk Decision -> Proposal Ledger.
 *
 * ICT signal is REAL: public Binance spot W1 klines stored with source + checksum.
 * The Quant payload is an explicitly labelled TECHNICAL_INTEGRATION_FIXTURE: no
 * genuine Quant SIGNAL_READY existed at capture time, so no threshold is changed
 * and no live signal is claimed. Read-only public data; disposable database only;
 * no order, testnet order, withdrawal, credential, migration or production write.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const connection = process.env.RADAR_TEST_PG_URL || '';
if (!connection) throw new Error('RADAR_TEST_PG_URL is required');
const target = new URL(connection);
if (!['localhost', '127.0.0.1'].includes(target.hostname) || !/test/i.test(target.pathname.replace(/^\//, ''))) {
  throw new Error('refusing non-disposable database');
}

const fixture = JSON.parse(readFileSync(path.join(root, 'test/fixtures/btcusdt-w1-public-klines-20261216.json'), 'utf8'));
const sha = `${fixture.candles.length}-${createHash('sha256').update(JSON.stringify(fixture.candles)).digest('hex')}`;
if (sha !== fixture.sha256) throw new Error('PUBLIC_KLINES_CHECKSUM_MISMATCH');
if (!fixture.source.startsWith('https://data-api.binance.vision/')) throw new Error('PUBLIC_KLINES_SOURCE_INVALID');

const { detectIctSetup } = await import(path.join(root, 'supabase/functions/nexus-quant-agent/ict.js'));
const ict = detectIctSetup({ candles: fixture.candles, timeframe: 'W1', now: Date.parse(fixture.fetched_at) });
if (ict.status !== 'SIGNAL_READY' || (ict.bias !== 'BULLISH' && ict.bias !== 'BEARISH')) {
  throw new Error(`REAL_ICT_NOT_SIGNAL_READY:${ict.status}:${ict.reason ?? ''}`);
}
const closedAt = new Date(ict.closedCandleAt ?? fixture.candles.at(-1).closeTime).toISOString();
const asOf = closedAt;
const direction = ict.bias === 'BULLISH' ? 'LONG' : 'SHORT';
const sign = direction === 'LONG' ? 1 : -1;
const entry = Number(ict.lastPrice || fixture.candles.at(-1).close);
const stop = entry - sign * (entry * 0.015);
const tp1 = entry + sign * (entry * 0.015);
const tp2 = entry + sign * (entry * 0.03);
const tp3 = entry + sign * (entry * 0.045);
const round = (v) => Number(v.toFixed(8));
const plan = {
  direction, reference_entry: round(entry), stop_loss: round(stop),
  tp1: round(tp1), tp2: round(tp2), tp3: round(tp3),
  risk_reward: { tp1: 1, tp2: 2, tp3: 3 },
  notional_usd: 500, quantity: round(500 / entry),
  tick_size: '0.01', status: 'PROPOSAL_ONLY',
};
const quant = {
  schema_version: 'quant-agent-result.v1', status: 'analysis_complete',
  source: 'binance-usdm-public-rest', as_of: asOf,
  data_kind: 'TECHNICAL_INTEGRATION_FIXTURE', generated_at: new Date().toISOString(),
  signal: {
    signal_state: 'SIGNAL_READY', direction, trade_plan: plan, blockers: [],
    formula_quality: { coverage_pass: true, evaluated_count: 150, formula_count: 200 },
    market_quality: { data_fresh: true, source: 'public-binance' },
  },
  proposal: plan,
  safety: { orders_created: false, live_trading: false, withdrawal: false, proposal_only: true },
};

const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const litTxt = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::text`;
const txt = (v) => `'${String(v).replaceAll("'", "''")}'`;
const arr = (values) => `ARRAY[${values.map((v) => `'${String(v).replaceAll("'", "''")}'`).join(',')}]::text[]`;

const sql = `
begin;
do $$
declare
  v_task uuid; v_scan uuid; v_result bigint; v_decision jsonb; v_row nexus.quant_ict_quant_decisions%rowtype;
  v_neg_task uuid; v_neg_result bigint; v_neg_json jsonb; v_neg_plan jsonb; v_neg_ict bigint;
  v_audits integer; v_decisions integer; v_case record;
begin
  perform public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
    'ict-risk-ledger-proof','enable proposal-only ledger cycle proof');
  update nexus.agents set capability_manifest=capability_manifest || '{"propose_signal":true}'::jsonb
   where division_code='04' and name='Quant Trading Agent' and status='approved'
     and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1');
  if not found then raise exception 'approved Quant agent fixture missing'; end if;

  v_task:=public.nexus_enqueue_task('quant.universe_scan','ict-risk-ledger-proof',
    'ict-risk-ledger-scan',${litTxt({ symbol: 'BTCUSDT', timeframe: 'W1' })},0::smallint);
  update nexus.tasks set status='succeeded',output_ref='ict_risk_ledger_scan',lease_owner=null,lease_expires_at=null
   where id=v_task;
  insert into nexus.quant_ict_scans(task_id,timeframe,candidate_count,metadata)
  values(v_task,'W1',1,'{"fixture":"real-public-w1-ict"}'::jsonb) returning id into v_scan;
  insert into nexus.quant_ict_scan_results(
    scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
  values(v_scan,${txt(fixture.symbol)},'W1','SIGNAL_READY',${txt(ict.bias)},${Number(ict.confluenceScore)},
    ${arr(ict.setupTypes ?? [])},${Number(entry)},${txt(closedAt)},
    '{"chain":"real-public-spot-w1-ict","quant":"TECHNICAL_INTEGRATION_FIXTURE"}'::jsonb)
  returning id into v_result;

  v_decision:=public.nexus_enqueue_due_ict_quant_tasks(clock_timestamp());
  if v_decision->>'status'<>'ok' or (v_decision->>'enqueued')::integer<>1 then
    raise exception 'fresh real ICT signal was not enqueued: %',v_decision;
  end if;
  select id into v_task from nexus.tasks
   where requested_by='system:ict-quant-bridge' and status='queued'
     and (input_ref::jsonb->>'ict_result_id')=v_result::text
   order by created_at desc limit 1;
  if v_task is null then raise exception 'linked quant task missing'; end if;
  update nexus.tasks set status='claimed',lease_owner='ict-risk-ledger-proof',
    lease_expires_at=clock_timestamp()+interval '2 minutes',fencing_token=1,attempt_count=1
   where id=v_task;
  if not public.nexus_start_task(v_task,'ict-risk-ledger-proof',1,90) then
    raise exception 'quant task start failed';
  end if;

  v_decision:=public.nexus_record_ict_quant_decision(v_result,v_task,'ict-risk-ledger-proof',1,
    'quant-engine-b45-v1',${lit(quant)});
  if v_decision->>'status'<>'recorded' or v_decision->>'decision_status'<>'ACCEPTED'
    or jsonb_array_length(v_decision->'reason_codes')<>0 then
    raise exception 'validICT/Quant decision rejected: %',v_decision;
  end if;
  select * into v_row from nexus.quant_ict_quant_decisions
   where ict_result_id=v_result and engine_version='quant-engine-b45-v1';
  if not found or v_row.decision_status<>'ACCEPTED' or v_row.trade_plan is null
    or v_row.notional_usd<>500 or v_row.quantity<=0
    or v_row.risk_snapshot->>'virtual_notional_cap_usd'<>'1000'
    or v_row.risk_snapshot->>'proposal_only'<>'true' then
    raise exception 'accepted proposal with risk size was not persisted';
  end if;
  if v_row.trade_plan->>'direction'<>${txt(direction)} then
    raise exception 'persisted direction mismatch';
  end if;

  v_decision:=public.nexus_record_ict_quant_decision(v_result,v_task,'ict-risk-ledger-proof',1,
    'quant-engine-b45-v1',${lit(quant)});
  if v_decision->>'status'<>'existing' then raise exception 'replay was not idempotent: %',v_decision; end if;
  if (select count(*) from nexus.quant_ict_quant_decisions where ict_result_id=v_result)<>1 then
    raise exception 'replay created a duplicate decision';
  end if;

  v_decision:=public.nexus_enqueue_due_ict_quant_tasks(clock_timestamp());
  if v_decision->>'status'<>'ok' or (v_decision->>'enqueued')::integer<>0 then
    raise exception 'duplicate enqueue for same closed candle';
  end if;

  -- Negative cases: each must persist REJECTED with an explicit reason and no trade plan.
  for v_case in select * from (values
      ('XRPUSDT'::text,'geometry'::text,'TRADE_PLAN_GEOMETRY_INVALID'::text),
      ('BNBUSDT','size_cap','TRADE_PLAN_SIZE_EXCEEDS_VIRTUAL_CAP'),
      ('SOLUSDT','size_missing','TRADE_PLAN_SIZE_INVALID'),
      ('ADAUSDT','as_of_stale','QUANT_AS_OF_STALE'),
      ('AVAXUSDT','direction','ICT_QUANT_DIRECTION_MISMATCH'),
      ('LINKUSDT','safety','QUANT_SAFETY_CONTRACT_INVALID'),
      ('DOGEUSDT','provenance','QUANT_PROVENANCE_INVALID')
    ) c(symbol,mutation,expected_reason)
  loop
    v_neg_plan:=${lit(plan)}::jsonb;
    v_neg_json:=${lit(quant)}::jsonb;
    case v_case.mutation
      when 'geometry' then
        v_neg_json:=jsonb_set(v_neg_json,'{signal,trade_plan,tp1}','"999999"'::jsonb);
      when 'size_cap' then
        v_neg_json:=jsonb_set(v_neg_json,'{signal,trade_plan,notional_usd}','5000'::jsonb);
      when 'size_missing' then
        v_neg_plan:=(v_neg_plan - 'notional_usd') - 'quantity';
        v_neg_json:=jsonb_set(v_neg_json,'{signal,trade_plan}',v_neg_plan);
      when 'as_of_stale' then
        v_neg_json:=jsonb_set(v_neg_json,'{as_of}','"2020-01-01T00:00:00Z"'::jsonb);
      when 'direction' then
        v_neg_json:=jsonb_set(v_neg_json,'{signal,direction}','"${direction === 'LONG' ? 'SHORT' : 'LONG'}"'::jsonb);
      when 'safety' then
        v_neg_json:=jsonb_set(v_neg_json,'{safety,orders_created}','true'::jsonb);
      when 'provenance' then
        v_neg_json:=jsonb_set(v_neg_json,'{source}','""'::jsonb);
    end case;
    v_neg_json:=jsonb_set(v_neg_json,'{proposal}',v_neg_json->'signal'->'trade_plan');

    v_neg_task:=public.nexus_enqueue_task('quant.analyze','ict-risk-ledger-proof',
      'ict-risk-ledger-neg-'||v_case.mutation,
      jsonb_build_object('ict_result_id',0,'symbol',v_case.symbol,'timeframe','W1')::text,0::smallint);
    insert into nexus.quant_ict_scans(task_id,timeframe,candidate_count,metadata)
    values(v_neg_task,'W1',1,jsonb_build_object('fixture',v_case.mutation)) returning id into v_scan;
    insert into nexus.quant_ict_scan_results(scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
    values(v_scan,v_case.symbol,'W1','SIGNAL_READY',${txt(ict.bias)},65,${arr(ict.setupTypes ?? [])},1,
      clock_timestamp()-interval '1 minute',jsonb_build_object('fixture',v_case.mutation)) returning id into v_neg_result;
    update nexus.tasks set status='running',lease_owner='ict-risk-ledger-proof',
      lease_expires_at=clock_timestamp()+interval '2 minutes',fencing_token=1,attempt_count=1,
      input_ref=jsonb_build_object('ict_result_id',v_neg_result)
     where id=v_neg_task;
    v_decision:=public.nexus_record_ict_quant_decision(v_neg_result,v_neg_task,'ict-risk-ledger-proof',1,
      'quant-engine-b45-v1',v_neg_json);
    if v_decision->>'decision_status'<>'REJECTED'
      or not (v_decision->'reason_codes' ? v_case.expected_reason) then
      raise exception 'negative case % was not rejected with reason %: %',
        v_case.mutation,v_case.expected_reason,v_decision;
    end if;
    if exists(select 1 from nexus.quant_ict_quant_decisions
      where ict_result_id=v_neg_result and trade_plan is not null) then
      raise exception 'rejected decision % persisted an executable plan',v_case.mutation;
    end if;
  end loop;

  select count(*) into v_decisions from nexus.quant_ict_quant_decisions
   where created_at>clock_timestamp()-interval '10 minutes';
  if v_decisions<>8 then raise exception 'unexpected decision count: %',v_decisions; end if;
  select count(*) into v_audits from nexus.audit_events
   where action='quant.ict_quant_decision.recorded' and created_at>clock_timestamp()-interval '10 minutes';
  if v_audits<>8 then raise exception 'audit events missing: %',v_audits; end if;
end;
$$;
rollback;
`;

try {
  const out = execFileSync('psql', [connection, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
    input: sql, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  console.log('ICT_RISK_LEDGER_PROOF PASS');
  console.log(JSON.stringify({ ict_status: ict.status, bias: ict.bias, confluence: ict.confluenceScore,
    closed_at: closedAt, source: fixture.source, sha256: fixture.sha256, psql: out.trim() }));
} catch (error) {
  console.error('ICT_RISK_LEDGER_PROOF FAIL');
  console.error(String(error.stderr || error.message || error));
  process.exit(1);
}
