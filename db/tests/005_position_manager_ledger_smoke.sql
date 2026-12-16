-- Disposable PostgreSQL smoke test for the paper Position Manager ledger.
-- Proves fenced writes, partial TP, SL, idempotency, virtual-balance consistency,
-- trailing-stop opt-in, append-only history, restart read and least privilege.
BEGIN;

DO $$
DECLARE
  v_acc jsonb; v_claim jsonb; v_open jsonb; v_result jsonb; v_dash jsonb;
  v_plan jsonb; v_exit jsonb; v_exits jsonb; v_token bigint; v_positions jsonb;
  v_before_cash numeric; v_after_cash numeric; v_revised jsonb;
BEGIN
  v_acc := radar_pm.safety();
  IF (v_acc->>'paper_only')::boolean IS DISTINCT FROM true
     OR (v_acc->>'live_trading')::boolean IS DISTINCT FROM false
     OR (v_acc->>'execute_trade')::boolean IS DISTINCT FROM false
     OR (v_acc->>'withdraw')::boolean IS DISTINCT FROM false
     OR (v_acc->>'autonomy_stage')::integer <> 1
     OR (v_acc->>'daily_budget_usd')::numeric <> 0 THEN
    RAISE EXCEPTION 'safety flags violated';
  END IF;

  v_plan := jsonb_build_object(
    'proposal_id','PM-1','decision','ACCEPTED','reasons','[]'::jsonb,
    'symbol','BTCUSDT','side','LONG','reference_price',100,'quantity',1,'notional_usd',100,
    'stop_loss_price',97,'tp1_price',103,'tp2_price',106,'tp3_price',109,
    'initial_risk',3,'trailing_stop_enabled',false,'strategy_id','ict-scalp',
    'provenance_ref','fixture://pm-1');
  IF (radar_pm.record_proposal(v_plan)->>'status') <> 'recorded' THEN RAISE EXCEPTION 'proposal insert failed'; END IF;
  IF (radar_pm.record_proposal(v_plan)->>'status') <> 'duplicate' THEN RAISE EXCEPTION 'proposal replay accepted'; END IF;
  IF (SELECT count(*) FROM radar_pm.proposals) <> 1 THEN RAISE EXCEPTION 'proposal duplicated'; END IF;

  IF (SELECT count(*) FROM radar_pm.rejections WHERE ref='PM-BAD'
      AND reason LIKE 'PROPOSAL_REJECTED%') > 0 THEN
    RAISE EXCEPTION 'preexisting rejection';
  END IF;
  IF (radar_pm.record_proposal(v_plan || jsonb_build_object('proposal_id','PM-BAD',
    'decision','REJECTED','reasons',jsonb_build_array('NO_VALIDATED_SIGNAL')))->>'status') <> 'recorded' THEN
    RAISE EXCEPTION 'rejected proposal not recorded';
  END IF;
  IF (SELECT reasons FROM radar_pm.proposals WHERE proposal_id='PM-BAD')
     <> jsonb_build_array('NO_VALIDATED_SIGNAL') THEN
    RAISE EXCEPTION 'rejection reason not persisted';
  END IF;
  IF (radar_pm.record_proposal(jsonb_build_object('proposal_id','PM-MALFORMED',
    'decision','BOGUS'))->>'status') <> 'rejected' THEN
    RAISE EXCEPTION 'malformed proposal accepted';
  END IF;
  IF (SELECT count(*) FROM radar_pm.rejections WHERE reason='PM_PROPOSAL_INVALID') <> 1 THEN
    RAISE EXCEPTION 'malformed proposal rejection not persisted';
  END IF;

  v_claim := radar_pm.claim('radar-pm-cycle','worker-a',60,1000000);
  IF v_claim IS NULL OR (v_claim->>'token')::bigint < 1 THEN RAISE EXCEPTION 'lease claim failed'; END IF;
  v_token := (v_claim->>'token')::bigint;
  IF radar_pm.claim('radar-pm-cycle','worker-b',60,1000000) IS NOT NULL THEN
    RAISE EXCEPTION 'rival worker claimed the fence';
  END IF;

  v_open := radar_pm.open_position(jsonb_build_object(
    'plan_id','PM-1','symbol','BTCUSDT','side','LONG','strategy_id','ict-scalp',
    'entry_price',100,'entry_quantity',1,'entry_fee_usd',0,'initial_risk',3,
    'stop_loss_price',97,'tp1_price',103,'tp2_price',106,'tp3_price',109,
    'tp1_fraction',0.25,'tp2_fraction',0.25,'tp3_fraction',0.25,
    'trailing_stop_enabled',false,'provenance_ref','fixture://pm-1',
    'opened_at','2026-12-13T00:00:00Z'), 'worker-a', v_token);
  IF (v_open->>'status') <> 'opened' THEN RAISE EXCEPTION 'position open failed: %', v_open; END IF;
  IF (SELECT cash_usd FROM radar_pm.accounts) <> 9900 THEN RAISE EXCEPTION 'entry cash not reserved'; END IF;
  IF (radar_pm.open_position('{"plan_id":"PM-1"}','worker-a',v_token)->>'status') <> 'duplicate' THEN
    RAISE EXCEPTION 'position replay accepted';
  END IF;
  IF (radar_pm.open_position('{"plan_id":"PM-2","side":"LONG"}','worker-a',v_token+99)->>'status') <> 'rejected' THEN
    RAISE EXCEPTION 'stale fence opened a position';
  END IF;
  IF (SELECT count(*) FROM radar_pm.positions) <> 1 THEN RAISE EXCEPTION 'position count after replay'; END IF;
  IF (SELECT count(*) FROM radar_pm.rejections WHERE reason='PM_FENCE_INVALID') < 1 THEN
    RAISE EXCEPTION 'fence rejection not recorded';
  END IF;

  v_exit := jsonb_build_object(
    'event_id','PM-1:TP1','plan_id','PM-1','idempotency_key','PM-1:TP1','stage','TP1',
    'symbol','BTCUSDT','side','LONG','mark_price',103,'execution_price',103,
    'quantity',0.25,'fee_usd',0.0103,'slippage_usd',0.0026,
    'gross_pnl_usd',0.75,'net_pnl_usd',0.7397,'closed_at','2026-12-13T00:01:00Z',
    'provenance_ref','fixture://pm-1','strategy_id','ict-scalp','reason','TP1_HIT');
  v_result := radar_pm.apply_exits('PM-1', jsonb_build_array(v_exit), 'worker-a', v_token);
  IF (v_result->>'status') <> 'applied' THEN RAISE EXCEPTION 'TP1 not applied: %', v_result; END IF;
  IF abs((SELECT cash_usd FROM radar_pm.accounts) - 9925.7397) > 1e-4 THEN
    RAISE EXCEPTION 'partial exit cash mismatch';
  END IF;
  IF abs((SELECT realized_pnl_usd FROM radar_pm.accounts) - 0.7397) > 1e-6 THEN
    RAISE EXCEPTION 'partial exit realized PnL mismatch';
  END IF;
  IF abs((SELECT remaining_quantity FROM radar_pm.positions WHERE plan_id='PM-1') - 0.75) > 1e-9 THEN
    RAISE EXCEPTION 'partial quantity not reduced';
  END IF;

  v_before_cash := (SELECT cash_usd FROM radar_pm.accounts);
  v_result := radar_pm.apply_exits('PM-1', jsonb_build_array(v_exit), 'worker-a', v_token);
  IF (v_result->>'status') <> 'duplicate' THEN RAISE EXCEPTION 'duplicate exit not detected'; END IF;
  IF (SELECT cash_usd FROM radar_pm.accounts) <> v_before_cash THEN
    RAISE EXCEPTION 'duplicate exit changed balance';
  END IF;
  IF (SELECT count(*) FROM radar_pm.exit_events) <> 1 THEN RAISE EXCEPTION 'partial exit recorded twice'; END IF;

  v_exits := jsonb_build_array(jsonb_build_object(
    'event_id','PM-1:TP2','plan_id','PM-1','idempotency_key','PM-1:TP2','stage','TP2',
    'symbol','BTCUSDT','side','LONG','mark_price',106,'execution_price',106,
    'quantity',0.25,'fee_usd',0.0106,'slippage_usd',0.0027,
    'gross_pnl_usd',1.5,'net_pnl_usd',1.4894,'closed_at','2026-12-13T00:02:00Z',
    'provenance_ref','fixture://pm-1','strategy_id','ict-scalp','reason','TP2_HIT'),
    jsonb_build_object(
    'event_id','PM-1:SL','plan_id','PM-1','idempotency_key','PM-1:SL','stage','SL',
    'symbol','BTCUSDT','side','LONG','mark_price',96,'execution_price',96,
    'quantity',0.5,'fee_usd',0.0192,'slippage_usd',0.0048,
    'gross_pnl_usd',-2,'net_pnl_usd',-2.0192,'closed_at','2026-12-13T00:03:00Z',
    'provenance_ref','fixture://pm-1','strategy_id','ict-scalp','reason','STOP_LOSS_HIT'));
  v_result := radar_pm.apply_exits('PM-1', v_exits, 'worker-a', v_token);
  IF (v_result->>'status') <> 'applied' THEN RAISE EXCEPTION 'TP2+SL not applied: %', v_result; END IF;
  IF (SELECT status FROM radar_pm.positions WHERE plan_id='PM-1') <> 'CLOSED_SL' THEN
    RAISE EXCEPTION 'stopped position status inconsistent';
  END IF;
  IF abs((SELECT remaining_quantity FROM radar_pm.positions WHERE plan_id='PM-1')) > 1e-9 THEN
    RAISE EXCEPTION 'stopped position still has quantity';
  END IF;
  IF abs((SELECT realized_pnl_usd FROM radar_pm.accounts) - (0.7397 + 1.4894 - 2.0192)) > 1e-5 THEN
    RAISE EXCEPTION 'realized PnL inconsistent with ledger events';
  END IF;
  IF abs((SELECT realized_pnl_usd FROM radar_pm.accounts)
          - (SELECT sum(net_pnl_usd) FROM radar_pm.exit_events)) > 1e-5 THEN
    RAISE EXCEPTION 'account realized PnL does not equal ledger sum';
  END IF;
  IF (radar_pm.apply_exits('PM-1', jsonb_build_array(v_exit), 'worker-a', v_token)->>'status') <> 'rejected' THEN
    RAISE EXCEPTION 'closed position accepted another exit';
  END IF;

  -- A second position with explicit trailing-stop opt-in.
  IF (radar_pm.record_proposal(v_plan || jsonb_build_object('proposal_id','PM-2',
    'trailing_stop_enabled',true,'provenance_ref','fixture://pm-2'))->>'status') <> 'recorded' THEN
    RAISE EXCEPTION 'trailing proposal insert failed';
  END IF;
  IF (radar_pm.open_position(jsonb_build_object(
    'plan_id','PM-2','symbol','BTCUSDT','side','LONG','strategy_id','ict-scalp',
    'entry_price',100,'entry_quantity',1,'entry_fee_usd',0,'initial_risk',3,
    'stop_loss_price',97,'tp1_price',103,'tp2_price',106,'tp3_price',109,
    'tp1_fraction',0.25,'tp2_fraction',0.25,'tp3_fraction',0.25,
    'trailing_stop_enabled',true,'provenance_ref','fixture://pm-2',
    'opened_at','2026-12-13T00:00:00Z'), 'worker-a', v_token)->>'status') <> 'opened' THEN
    RAISE EXCEPTION 'trailing position open failed';
  END IF;
  IF (radar_pm.set_trailing_stop('PM-1', 99, 'worker-a', v_token)->>'status') <> 'rejected' THEN
    RAISE EXCEPTION 'trailing stop applied without strategy opt-in';
  END IF;
  IF (radar_pm.set_trailing_stop('PM-2', 101, 'worker-a', v_token)->>'status') <> 'updated' THEN
    RAISE EXCEPTION 'opt-in trailing stop rejected';
  END IF;
  IF (radar_pm.set_trailing_stop('PM-2', 100.5, 'worker-a', v_token)->>'status') <> 'unchanged' THEN
    RAISE EXCEPTION 'trailing stop ratcheted backwards';
  END IF;
  IF (radar_pm.set_trailing_stop('PM-2', 102, 'worker-a', v_token+99)->>'status') <> 'rejected' THEN
    RAISE EXCEPTION 'stale fence updated trailing stop';
  END IF;

  BEGIN
    UPDATE radar_pm.exit_events SET quantity = 1 WHERE event_id='PM-1:TP1';
    RAISE EXCEPTION 'ledger mutation was allowed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'radar_pm history is append-only%' THEN RAISE; END IF;
  END;

  v_positions := radar_pm.open_positions();
  IF jsonb_array_length(v_positions) <> 1
     OR (v_positions->0->>'plan_id') <> 'PM-2' THEN
    RAISE EXCEPTION 'restart recovery read wrong open positions: %', v_positions;
  END IF;
  v_dash := radar_pm.dashboard('{"BTCUSDT":103}'::jsonb);
  IF jsonb_array_length(v_dash->'positions') <> 1
     OR jsonb_array_length(v_dash->'positions'->0->'progress_pct') <> 3
     OR (v_dash->'positions'->0->>'status') <> 'OPEN' THEN
    RAISE EXCEPTION 'dashboard contract incomplete: %', v_dash;
  END IF;
  IF (v_dash->'positions'->0->'progress_pct'->>0)::numeric <= 0 THEN
    RAISE EXCEPTION 'TP target progress not reported';
  END IF;
  IF (v_dash->>'equity_usd') IS NULL OR (SELECT cash_usd FROM radar_pm.accounts) <= 0 THEN
    RAISE EXCEPTION 'virtual balance missing from dashboard';
  END IF;
  IF jsonb_array_length(v_dash->'events') < 3 THEN RAISE EXCEPTION 'ledger history missing'; END IF;

  v_revised := radar_pm.renew('radar-pm-cycle','worker-a',v_token,1000001);
  IF (v_revised->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'valid lease renewal rejected'; END IF;
  IF NOT radar_pm.release('radar-pm-cycle','worker-a',v_token) THEN RAISE EXCEPTION 'lease release failed'; END IF;
  IF radar_pm.claim('radar-pm-cycle','worker-b',60,1000002) IS NULL THEN
    RAISE EXCEPTION 'lease takeover after release failed';
  END IF;
END $$;

DO $$
BEGIN
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM radar_pm.safety();
    RAISE EXCEPTION 'anonymous role executed private ledger function';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END $$;
RESET ROLE;

ROLLBACK;
