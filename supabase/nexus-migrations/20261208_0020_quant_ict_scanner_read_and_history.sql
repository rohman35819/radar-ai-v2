-- Close the scanner read contract gap: show the latest result per symbol across
-- rotating scan batches (14-day window), allow a bounded 500-row read, and
-- expose a service-role-only scan history for authenticated NEXUS actions.
-- Additive only: no writes, no permissions, no trading/withdrawal surface.
begin;

create or replace function public.nexus_get_quant_ict_scanner(
  p_timeframe text default 'M5',
  p_limit integer default 5
) returns jsonb
language plpgsql security definer set search_path = pg_catalog,nexus
as $fn$
declare
  v_latest_id uuid;
  v_latest_at timestamptz;
  v_latest_candidates integer;
  v_scan_count integer;
  v_results jsonb;
begin
  if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then
    raise exception 'ICT timeframe invalid' using errcode='22023';
  end if;

  select count(*) into v_scan_count
  from nexus.quant_ict_scans where timeframe=p_timeframe;
  if v_scan_count=0 then
    return jsonb_build_object('timeframe',p_timeframe,'scan_id',null,'scanned_at',null,
      'candidate_count',0,'signal_count',0,'results','[]'::jsonb,
      'scan_count',0,'history_window_days',14);
  end if;

  select s.id,s.scanned_at,s.candidate_count into v_latest_id,v_latest_at,v_latest_candidates
  from nexus.quant_ict_scans s
  where s.timeframe=p_timeframe
  order by s.scanned_at desc,s.id desc
  limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
    'symbol',latest.symbol,'timeframe',p_timeframe,'status',latest.status,'bias',latest.bias,
    'confluence_score',latest.confluence_score,'setup_types',latest.setup_types,
    'last_price',latest.last_price,'closed_candle_at',latest.closed_candle_at,
    'details',latest.details,'scan_id',latest.scan_id,'scanned_at',latest.scanned_at
  ) order by case when latest.status='SIGNAL_READY' then 0 else 1 end,
    latest.confluence_score desc,latest.symbol),'[]'::jsonb)
  into v_results
  from (
    select distinct on (r.symbol) r.symbol,r.status,r.bias,r.confluence_score,
      r.setup_types,r.last_price,r.closed_candle_at,r.details,r.scan_id,s.scanned_at
    from nexus.quant_ict_scan_results r
    join nexus.quant_ict_scans s on s.id=r.scan_id
    where r.timeframe=p_timeframe and s.scanned_at>clock_timestamp()-interval '14 days'
    order by r.symbol,s.scanned_at desc,r.id desc
    limit greatest(1,least(coalesce(p_limit,5),500))
  ) latest;

  return jsonb_build_object(
    'timeframe',p_timeframe,'scan_id',v_latest_id,'scanned_at',v_latest_at,
    'candidate_count',v_latest_candidates,
    'signal_count',(select count(*) from jsonb_array_elements(v_results) item
      where item->>'status'='SIGNAL_READY'),
    'results',v_results,'scan_count',v_scan_count,'history_window_days',14
  );
end;
$fn$;

create or replace function public.nexus_list_quant_ict_scans(
  p_timeframe text default 'M5',
  p_limit integer default 20
) returns jsonb
language plpgsql security definer set search_path = pg_catalog,nexus
as $fn$
declare
  v_result jsonb;
begin
  if p_timeframe not in ('M5','M15','H1','H4','D1','W1') then
    raise exception 'ICT timeframe invalid' using errcode='22023';
  end if;
  select jsonb_build_object(
    'timeframe',p_timeframe,
    'scans',coalesce(jsonb_agg(jsonb_build_object(
      'scan_id',s.id,'scanned_at',s.scanned_at,'candidate_count',s.candidate_count,
      'signal_count',(select count(*) from nexus.quant_ict_scan_results r
        where r.scan_id=s.id and r.status='SIGNAL_READY'),
      'failed_count',(select count(*) from nexus.quant_ict_scan_results r
        where r.scan_id=s.id and r.status in ('FAILED','STALE')),
      'metadata',s.metadata
    ) order by s.scanned_at desc,s.id desc),'[]'::jsonb)
  ) into v_result
  from (
    select * from nexus.quant_ict_scans
    where timeframe=p_timeframe
    order by scanned_at desc,id desc
    limit greatest(1,least(coalesce(p_limit,20),50))
  ) s;
  return v_result;
end;
$fn$;

revoke all on function public.nexus_get_quant_ict_scanner(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_get_quant_ict_scanner(text,integer) to service_role;
revoke all on function public.nexus_list_quant_ict_scans(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_list_quant_ict_scans(text,integer) to service_role;

commit;
