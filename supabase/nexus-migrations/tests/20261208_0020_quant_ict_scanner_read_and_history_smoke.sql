-- Disposable smoke: latest-per-symbol read across rotating batches, bounded
-- 500-row response, ordered scan history and least-privilege grants.
begin;
do $$
declare
  v_old uuid;
  v_new uuid;
  v_old_scan uuid;
  v_new_scan uuid;
  v_read jsonb;
  v_history jsonb;
begin
  delete from nexus.quant_ict_scans;
  select id into v_old from nexus.tasks
    where id not in (select task_id from nexus.quant_ict_scans) order by created_at limit 1;
  select id into v_new from nexus.tasks
    where id not in (select task_id from nexus.quant_ict_scans) and id is distinct from v_old
    order by created_at desc limit 1;
  if v_old is null or v_new is null or v_old=v_new then
    raise exception 'two distinct task fixtures are required';
  end if;

  insert into nexus.quant_ict_scans(task_id,timeframe,scanned_at,candidate_count,metadata)
  values (v_old,'M5',clock_timestamp()-interval '2 hours',1,jsonb_build_object('fixture','older'))
  returning id into v_old_scan;
  insert into nexus.quant_ict_scans(task_id,timeframe,scanned_at,candidate_count,metadata)
  values (v_new,'M5',clock_timestamp()-interval '1 hour',1,jsonb_build_object('fixture','newer'))
  returning id into v_new_scan;

  insert into nexus.quant_ict_scan_candidates(scan_id,symbol,rank,quote_volume_usd)
  values (v_old_scan,'AAAUSDT',1,10000000),(v_new_scan,'BBBUSDT',1,20000000),
         (v_new_scan,'AAAUSDT',2,11000000);
  insert into nexus.quant_ict_scan_results(scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,details)
  values (v_old_scan,'AAAUSDT','M5','SIGNAL_READY','BULLISH',70,array['BOS_BULLISH'],jsonb_build_object('fixture','older')),
         (v_new_scan,'BBBUSDT','M5','NO_SIGNAL','NEUTRAL',20,array[]::text[],jsonb_build_object('fixture','newer')),
         (v_new_scan,'AAAUSDT','M5','STALE','NEUTRAL',0,array[]::text[],jsonb_build_object('reason','SCHEDULED_CANDLE_NOT_FOUND'));

  v_read:=public.nexus_get_quant_ict_scanner('M5',500);
  if jsonb_array_length(v_read->'results')<>2
    or (v_read->>'signal_count')::integer<>0
    or v_read->>'scan_id'<>v_new_scan::text
    or exists (select 1 from jsonb_array_elements(v_read->'results') item
      where item->>'timeframe' is distinct from 'M5') then
    raise exception 'latest-per-symbol read failed: %',v_read;
  end if;
  if not exists (select 1 from jsonb_array_elements(v_read->'results') item
      where item->>'symbol'='AAAUSDT' and item->>'status'='STALE'
        and item->>'scan_id'=v_new_scan::text) then
    raise exception 'newer symbol result did not supersede the older one';
  end if;

  if jsonb_array_length(public.nexus_get_quant_ict_scanner('M5',1)->'results')<>1 then
    raise exception 'bounded read limit is not enforced';
  end if;

  v_history:=public.nexus_list_quant_ict_scans('M5',20);
  if jsonb_array_length(v_history->'scans')<>2
    or (v_history->'scans'->0->>'scan_id')<>v_new_scan::text
    or (v_history->'scans'->1->>'scan_id')<>v_old_scan::text
    or (v_history->'scans'->0->>'failed_count')::integer<>1 then
    raise exception 'scan history is not ordered or lacks counts: %',v_history;
  end if;

  if has_function_privilege('anon','public.nexus_get_quant_ict_scanner(text,integer)','EXECUTE')
    or has_function_privilege('authenticated','public.nexus_get_quant_ict_scanner(text,integer)','EXECUTE')
    or has_function_privilege('anon','public.nexus_list_quant_ict_scans(text,integer)','EXECUTE')
    or has_function_privilege('authenticated','public.nexus_list_quant_ict_scans(text,integer)','EXECUTE')
    or not has_function_privilege('service_role','public.nexus_list_quant_ict_scans(text,integer)','EXECUTE') then
    raise exception 'scanner read/history RPC grants must be service-role only';
  end if;
end $$;
rollback;
