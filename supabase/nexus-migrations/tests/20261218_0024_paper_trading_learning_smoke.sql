-- Disposable smoke for Paper Trading learning persistence. All changes roll back.
begin;
do $$
declare
  v_owner text := 'owner-smoke';
  v_signal uuid; v_position uuid; v_eval bigint; v_rec uuid;
  v_result jsonb; v_report jsonb; v_other jsonb; v_loss_position uuid;
begin
  if not has_function_privilege('service_role','nexus.nexus_record_paper_signal(text,text,uuid,text,text,text,text,numeric,numeric,jsonb,text[],text,text)','EXECUTE')
    or has_function_privilege('anon','nexus.nexus_record_paper_signal(text,text,uuid,text,text,text,text,numeric,numeric,jsonb,text[],text,text)','EXECUTE') then
    raise exception 'paper signal RPC privilege boundary invalid';
  end if;
  if not has_function_privilege('authenticated','public.nexus_paper_learning_report(text,text,text,integer)','EXECUTE')
    or has_function_privilege('anon','public.nexus_paper_learning_report(text,text,text,integer)','EXECUTE') then
    raise exception 'paper learning read RPC privilege boundary invalid';
  end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='nexus' and c.relname='paper_learning_signals' and not c.relrowsecurity) then
    raise exception 'paper learning RLS not enabled';
  end if;

  v_result := nexus.nexus_record_paper_signal(v_owner,'paper-learning-smoke-signal', null, 'BTCUSDT', 'H1',
    'SIGNAL_READY','LONG',0.72,0.65,
    '{"source":"public-binance","candles":3,"as_of":"2026-12-18T00:00:00Z"}'::jsonb,
    array['atr_expansion_signal','rsi_14_signal'],'quant-engine-b45-v1','quant-engine-b45-v1');
  if v_result->>'status' <> 'recorded' then raise exception 'signal not recorded: %', v_result; end if;
  v_signal := (v_result->>'signal_id')::uuid;
  v_result := nexus.nexus_record_paper_signal(v_owner,'paper-learning-smoke-signal', null, 'BTCUSDT', 'H1',
    'SIGNAL_READY','LONG',0.72,0.65,'{}'::jsonb,array['x'],'quant-engine-b45-v1','quant-engine-b45-v1');
  if v_result->>'status' <> 'existing' then raise exception 'signal replay duplicated'; end if;

  v_result := nexus.nexus_record_paper_position(v_owner,v_signal,'paper-learning-smoke-position','BTCUSDT','LONG',3,
    1000,333.33333333,25,69.1666,100,98,102,104,106,
    '{"initial_margin_usd":333.33333333,"maintenance_rate":0.025,"liquidation_fee":0.0125}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'position not recorded: %', v_result; end if;
  v_position := (v_result->>'position_id')::uuid;

  v_result := nexus.nexus_record_paper_event(v_owner,v_position,'paper-learning-smoke-entry','ENTRY',100.01,10,0.4,0.01,0,0,'{}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'entry event not recorded'; end if;
  v_result := nexus.nexus_record_paper_event(v_owner,v_position,'paper-learning-smoke-tp1','TP1',102,3,0.12,0.01,0,6,'{}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'TP1 event not recorded'; end if;
  v_result := nexus.nexus_record_paper_event(v_owner,v_position,'paper-learning-smoke-tp2','TP2',104,3,0.12,0.01,0,12,'{}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'TP2 event not recorded'; end if;
  v_result := nexus.nexus_record_paper_event(v_owner,v_position,'paper-learning-smoke-tp3','TP3',106,4,0.16,0.01,0,24,'{}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'TP3 event not recorded'; end if;
  v_result := nexus.nexus_record_paper_event(v_owner,v_position,'paper-learning-smoke-tp3','TP3',106,4,0.16,0.01,0,24,'{}'::jsonb);
  if v_result->>'status' <> 'existing' then raise exception 'TP3 replay duplicated'; end if;
  v_result := nexus.nexus_record_paper_event(v_owner,v_position,'paper-learning-smoke-funding','FUNDING',null,null,0,0,-0.5,-0.5,'{"rate":0.0001,"hours":8}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'funding event not recorded'; end if;

  if not has_function_privilege('service_role','nexus.nexus_close_paper_position(text,uuid,text)','EXECUTE')
    or has_function_privilege('anon','nexus.nexus_close_paper_position(text,uuid,text)','EXECUTE') then
    raise exception 'paper position close RPC privilege boundary invalid';
  end if;
  v_result := nexus.nexus_close_paper_position(v_owner,v_position, 'CLOSED');
  if v_result->>'status' <> 'recorded' then raise exception 'position close not recorded: %', v_result; end if;
  if (select status from nexus.paper_learning_positions where id=v_position) <> 'CLOSED' then
    raise exception 'position status not transitioned';
  end if;
  v_result := nexus.nexus_close_paper_position(v_owner,v_position, 'LIQUIDATED');
  if (select status from nexus.paper_learning_positions where id=v_position) <> 'CLOSED' then
    raise exception 'closed position status must not regress';
  end if;

  -- A losing closed trade after the winner must produce a positive max drawdown.
  v_result := nexus.nexus_record_paper_position(v_owner,v_signal,'paper-learning-smoke-loss','BTCUSDT','LONG',3,
    1000,333.33333333,25,69.1666,100,98,102,104,106,'{}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'loss position not recorded'; end if;
  v_loss_position := (v_result->>'position_id')::uuid;
  v_result := nexus.nexus_record_paper_event(v_owner,v_loss_position,'paper-learning-smoke-sl','SL',98,10,0.4,0.01,0,-10,'{}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'SL event not recorded'; end if;
  v_result := nexus.nexus_close_paper_position(v_owner,v_loss_position,'CLOSED');
  if v_result->>'status' <> 'recorded' then raise exception 'loss position close failed'; end if;

  v_result := nexus.nexus_record_paper_evaluation(v_owner,'paper-learning-smoke-evaluation',
    '{"symbol":"BTCUSDT","timeframe":"H1"}'::jsonb,
    '{"win_rate":100,"expectancy_usd":7.35,"profit_factor":null,"max_drawdown_usd":10}'::jsonb,4);
  if v_result->>'status' <> 'recorded' then raise exception 'evaluation not recorded'; end if;
  v_eval := (v_result->>'evaluation_id')::bigint;
  v_result := nexus.nexus_propose_paper_recommendation(v_owner,v_eval,'paper-learning-smoke-recommendation',
    'PROPOSE_ONLY: increase sample size before any strategy change','{"requires_bos_approval":true}'::jsonb);
  if v_result->>'status' <> 'recorded' then raise exception 'recommendation not recorded'; end if;
  v_rec := (v_result->>'recommendation_id')::uuid;

  if (select count(*) from nexus.paper_learning_events where provenance_ref='paper-learning-smoke-tp3') <> 1 then
    raise exception 'duplicate event persisted';
  end if;
  begin
    update nexus.paper_learning_signals set direction='SHORT' where id=v_signal;
    raise exception 'direct mutation unexpectedly allowed';
  exception when insufficient_privilege then null;
  end;

  v_report := public.nexus_paper_learning_report(v_owner, null, null, 10);
  if (v_report->'counts'->>'signals')::int <> 1
    or (v_report->'counts'->>'positions')::int <> 2
    or (v_report->'counts'->>'events')::int <> 6
    or (v_report->'sample_count')::int <> 2
    or (v_report->>'max_drawdown_usd')::numeric <> 10
    or v_report->'by_symbol'->'BTCUSDT' is null
    or v_report->'by_timeframe'->'H1' is null
    or v_report->'by_side'->'LONG' is null
    or v_report->'by_strategy'->'quant-engine-b45-v1' is null
    or v_report->'by_leverage'->'3' is null
    or jsonb_array_length(v_report->'recent_recommendations') <> 1 then
    raise exception 'NEXUS learning report incomplete: %', v_report;
  end if;

  -- Owner isolation: a different authenticated subject must see no data at all.
  v_other := public.nexus_paper_learning_report('owner-other', null, null, 10);
  if (v_other->'counts'->>'signals')::int <> 0
    or (v_other->'counts'->>'positions')::int <> 0
    or (v_other->'counts'->>'events')::int <> 0
    or (v_other->'counts'->>'evaluations')::int <> 0
    or (v_other->'counts'->>'recommendations')::int <> 0
    or jsonb_array_length(v_other->'recent_signals') <> 0 then
    raise exception 'owner scoping leaked cross-owner data: %', v_other;
  end if;
end $$;
rollback;
