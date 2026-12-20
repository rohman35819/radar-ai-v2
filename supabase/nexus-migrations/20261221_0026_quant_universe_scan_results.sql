-- Durable, idempotent results of the full USDT-M Quant gate scan.
-- Read-only research ledger. No order/withdrawal path. RLS forced, service-role RPC only.
begin;

create table if not exists nexus.quant_universe_scan_results (
  provenance_ref text primary key check (length(provenance_ref) between 1 and 512),
  batch_id text not null check (length(batch_id) between 1 and 64),
  symbol text not null check (symbol ~ '^[A-Z0-9]{3,20}USDT$'),
  timeframe text not null check (timeframe in ('M5','M15','M30','H1','H4','D1','W1')),
  terminal_status text not null check (terminal_status in ('PASS','REJECTED','ERROR')),
  signal_state text,
  composite_alpha_score numeric(20,10),
  risk_filter_strength numeric(20,10),
  blockers text[] not null default '{}'::text[],
  reason_codes text[] not null default '{}'::text[],
  market_context jsonb not null check (jsonb_typeof(market_context)='object'),
  closed_at timestamptz,
  evaluated_at timestamptz not null default clock_timestamp(),
  duration_ms integer not null default 0 check (duration_ms >= 0),
  error_code text,
  engine_version text not null,
  thresholds jsonb not null check (jsonb_typeof(thresholds)='object')
);
create index if not exists quant_universe_scan_results_batch_idx
  on nexus.quant_universe_scan_results(batch_id, symbol);
create index if not exists quant_universe_scan_results_symbol_idx
  on nexus.quant_universe_scan_results(symbol, timeframe, evaluated_at desc);

alter table nexus.quant_universe_scan_results enable row level security;
alter table nexus.quant_universe_scan_results force row level security;
revoke all on table nexus.quant_universe_scan_results from public,anon,authenticated,service_role;

create or replace function nexus.reject_quant_universe_scan_mutation()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  raise exception 'quant universe scan history is append-only through service-role RPC' using errcode='42501';
end $$;
revoke all on function nexus.reject_quant_universe_scan_mutation() from public,anon,authenticated,service_role;
drop trigger if exists reject_quant_universe_scan_mutation on nexus.quant_universe_scan_results;
create trigger reject_quant_universe_scan_mutation before update or delete on nexus.quant_universe_scan_results
  for each row execute function nexus.reject_quant_universe_scan_mutation();

create or replace function public.nexus_record_quant_universe_scan_batch(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, nexus as $$
declare v_inserted integer := 0; v_total integer;
begin
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'rows must be an array' using errcode='22023'; end if;
  select jsonb_array_length(p_rows) into v_total;
  insert into nexus.quant_universe_scan_results(
    provenance_ref,batch_id,symbol,timeframe,terminal_status,signal_state,composite_alpha_score,
    risk_filter_strength,blockers,reason_codes,market_context,closed_at,evaluated_at,duration_ms,
    error_code,engine_version,thresholds)
  select
    r->>'provenance_ref', r->>'batch_id', r->>'symbol', r->>'timeframe', r->>'terminal_status',
    r->>'signal_state', (r->>'composite_alpha_score')::numeric, (r->>'risk_filter_strength')::numeric,
    coalesce((select array_agg(x.value#>>'{}') from jsonb_array_elements(r->'blockers') x),'{}'::text[]),
    coalesce((select array_agg(x.value#>>'{}') from jsonb_array_elements(r->'reason_codes') x),'{}'::text[]),
    coalesce(r->'market_context','{}'::jsonb),
    case when r->>'closed_at' is null then null else (r->>'closed_at')::timestamptz end,
    case when r->>'evaluated_at' is null then clock_timestamp() else (r->>'evaluated_at')::timestamptz end,
    coalesce((r->>'duration_ms')::integer,0), r->>'error_code',
    coalesce(r->>'engine_version','quant-engine-unknown'),
    coalesce(r->'thresholds','{"composite":0.65,"risk":0.6}'::jsonb)
  from jsonb_array_elements(p_rows) r
  on conflict (provenance_ref) do nothing;
  get diagnostics v_inserted = row_count;
  return jsonb_build_object('status','ok','submitted',v_total,'inserted',v_inserted);
end $$;
revoke all on function public.nexus_record_quant_universe_scan_batch(jsonb) from public,anon,authenticated;
grant execute on function public.nexus_record_quant_universe_scan_batch(jsonb) to service_role;
commit;
