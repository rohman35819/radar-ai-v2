-- Additive, proposal-only database Trade Ledger for the paper Position Manager.
-- Applied by CI to disposable PostgreSQL only. NOT applied to production.
-- Virtual cash only. No exchange client, no order, no withdrawal, no secret.
BEGIN;

CREATE SCHEMA IF NOT EXISTS radar_pm;

CREATE TABLE IF NOT EXISTS radar_pm.accounts (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  account_id text NOT NULL CHECK (account_id ~ '^[a-z0-9-]{3,64}$'),
  starting_cash_usd numeric(24,8) NOT NULL CHECK (starting_cash_usd > 0),
  cash_usd numeric(24,8) NOT NULL,
  realized_pnl_usd numeric(24,8) NOT NULL DEFAULT 0,
  fees_usd numeric(24,8) NOT NULL DEFAULT 0,
  slippage_usd numeric(24,8) NOT NULL DEFAULT 0,
  paper_only boolean NOT NULL CHECK (paper_only),
  live_trading boolean NOT NULL CHECK (NOT live_trading),
  execute_trade boolean NOT NULL CHECK (NOT execute_trade),
  withdraw boolean NOT NULL CHECK (NOT withdraw),
  autonomy_stage smallint NOT NULL CHECK (autonomy_stage = 1),
  daily_budget_usd numeric(24,8) NOT NULL CHECK (daily_budget_usd = 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO radar_pm.accounts (
  id, account_id, starting_cash_usd, cash_usd, realized_pnl_usd, fees_usd, slippage_usd,
  paper_only, live_trading, execute_trade, withdraw, autonomy_stage, daily_budget_usd
) VALUES (true, 'radar-paper-virtual-pm', 10000, 10000, 0, 0, 0, true, false, false, false, 1, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS radar_pm.leases (
  key text PRIMARY KEY CHECK (length(key) BETWEEN 3 AND 64),
  owner text NOT NULL,
  token bigint NOT NULL CHECK (token > 0),
  expires_at timestamptz NOT NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS radar_pm.proposals (
  proposal_id text PRIMARY KEY CHECK (proposal_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  decision text NOT NULL CHECK (decision IN ('ACCEPTED','REJECTED')),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons) = 'array'),
  symbol text NOT NULL CHECK (symbol ~ '^[A-Z0-9]{5,20}$'),
  side text NOT NULL CHECK (side IN ('LONG','SHORT')),
  reference_price numeric(24,10) NOT NULL CHECK (reference_price > 0),
  quantity numeric(30,12) NOT NULL CHECK (quantity > 0),
  notional_usd numeric(24,8) NOT NULL CHECK (notional_usd > 0),
  stop_loss_price numeric(24,10) NOT NULL CHECK (stop_loss_price > 0),
  tp1_price numeric(24,10) NOT NULL CHECK (tp1_price > 0),
  tp2_price numeric(24,10) NOT NULL CHECK (tp2_price > 0),
  tp3_price numeric(24,10) NOT NULL CHECK (tp3_price > 0),
  initial_risk numeric(24,10) NOT NULL CHECK (initial_risk > 0),
  trailing_stop_enabled boolean NOT NULL,
  strategy_id text NOT NULL CHECK (length(strategy_id) BETWEEN 1 AND 64),
  provenance_ref text NOT NULL CHECK (length(provenance_ref) BETWEEN 1 AND 512),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS radar_pm.positions (
  plan_id text PRIMARY KEY CHECK (plan_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  symbol text NOT NULL CHECK (symbol ~ '^[A-Z0-9]{5,20}$'),
  side text NOT NULL CHECK (side IN ('LONG','SHORT')),
  strategy_id text NOT NULL,
  entry_price numeric(24,10) NOT NULL CHECK (entry_price > 0),
  entry_quantity numeric(30,12) NOT NULL CHECK (entry_quantity > 0),
  remaining_quantity numeric(30,12) NOT NULL CHECK (remaining_quantity >= 0),
  entry_fee_usd numeric(24,8) NOT NULL CHECK (entry_fee_usd >= 0),
  initial_risk numeric(24,10) NOT NULL CHECK (initial_risk > 0),
  stop_loss_price numeric(24,10) NOT NULL CHECK (stop_loss_price > 0),
  tp1_price numeric(24,10) NOT NULL CHECK (tp1_price > 0),
  tp2_price numeric(24,10) NOT NULL CHECK (tp2_price > 0),
  tp3_price numeric(24,10) NOT NULL CHECK (tp3_price > 0),
  tp1_fraction numeric(8,6) NOT NULL CHECK (tp1_fraction BETWEEN 0 AND 1),
  tp2_fraction numeric(8,6) NOT NULL CHECK (tp2_fraction BETWEEN 0 AND 1),
  tp3_fraction numeric(8,6) NOT NULL CHECK (tp3_fraction BETWEEN 0 AND 1),
  trailing_stop_enabled boolean NOT NULL,
  trailing_stop_price numeric(24,10) NOT NULL CHECK (trailing_stop_price > 0),
  status text NOT NULL CHECK (status IN ('OPEN','CLOSED_TP','CLOSED_SL')),
  closed_stages jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(closed_stages) = 'array'),
  provenance_ref text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS radar_pm.exit_events (
  event_id text PRIMARY KEY CHECK (event_id ~ '^[A-Za-z0-9._:-]{1,160}$'),
  plan_id text NOT NULL REFERENCES radar_pm.positions(plan_id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  stage text NOT NULL CHECK (stage IN ('TP1','TP2','TP3','SL')),
  mark_price numeric(24,10) NOT NULL CHECK (mark_price > 0),
  execution_price numeric(24,10) NOT NULL CHECK (execution_price > 0),
  quantity numeric(30,12) NOT NULL CHECK (quantity > 0),
  fee_usd numeric(24,8) NOT NULL CHECK (fee_usd >= 0),
  slippage_usd numeric(24,8) NOT NULL CHECK (slippage_usd >= 0),
  gross_pnl_usd numeric(24,8) NOT NULL,
  net_pnl_usd numeric(24,8) NOT NULL,
  closed_at timestamptz NOT NULL,
  provenance_ref text NOT NULL,
  strategy_id text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, stage)
);

CREATE TABLE IF NOT EXISTS radar_pm.rejections (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  ref text NOT NULL,
  reason text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION radar_pm.reject_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'radar_pm history is append-only';
END;
$$;

DROP TRIGGER IF EXISTS proposals_append_only ON radar_pm.proposals;
CREATE TRIGGER proposals_append_only BEFORE UPDATE OR DELETE ON radar_pm.proposals
  FOR EACH ROW EXECUTE FUNCTION radar_pm.reject_mutation();
DROP TRIGGER IF EXISTS exit_events_append_only ON radar_pm.exit_events;
CREATE TRIGGER exit_events_append_only BEFORE UPDATE OR DELETE ON radar_pm.exit_events
  FOR EACH ROW EXECUTE FUNCTION radar_pm.reject_mutation();
DROP TRIGGER IF EXISTS rejections_append_only ON radar_pm.rejections;
CREATE TRIGGER rejections_append_only BEFORE UPDATE OR DELETE ON radar_pm.rejections
  FOR EACH ROW EXECUTE FUNCTION radar_pm.reject_mutation();

ALTER TABLE radar_pm.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.leases FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.proposals FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.positions FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.exit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.exit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.rejections ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_pm.rejections FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Read contracts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION radar_pm.safety()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'account_id', account_id, 'starting_cash_usd', starting_cash_usd, 'cash_usd', cash_usd,
    'realized_pnl_usd', realized_pnl_usd, 'fees_usd', fees_usd, 'slippage_usd', slippage_usd,
    'paper_only', paper_only, 'live_trading', live_trading, 'execute_trade', execute_trade,
    'withdraw', withdraw, 'autonomy_stage', autonomy_stage, 'daily_budget_usd', daily_budget_usd)
  FROM radar_pm.accounts WHERE id = true
$$;

CREATE OR REPLACE FUNCTION radar_pm.position(p_plan_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT to_jsonb(p) FROM radar_pm.positions p WHERE p.plan_id = p_plan_id
$$;

CREATE OR REPLACE FUNCTION radar_pm.open_positions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.plan_id), '[]'::jsonb)
  FROM radar_pm.positions p WHERE p.status = 'OPEN'
$$;

-- A fixed lease key is the single cycle fence. All mutating RPCs re-check it.
CREATE OR REPLACE FUNCTION radar_pm.fence_valid(p_worker text, p_token bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM radar_pm.leases l
    WHERE l.key = 'radar-pm-cycle' AND l.owner = p_worker AND l.token = p_token
      AND l.expires_at > now())
$$;

CREATE OR REPLACE FUNCTION radar_pm.claim(
  p_key text, p_worker text, p_seconds integer, p_now_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_row radar_pm.leases%ROWTYPE; v_token bigint;
BEGIN
  IF p_key <> 'radar-pm-cycle' OR p_seconds < 15 OR p_seconds > 300 THEN
    RAISE EXCEPTION 'radar_pm_lease_arguments_invalid';
  END IF;
  SELECT * INTO v_row FROM radar_pm.leases l WHERE l.key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO radar_pm.leases(key, owner, token, expires_at)
      VALUES (p_key, p_worker, 1, now() + (p_seconds || ' seconds')::interval)
      RETURNING * INTO v_row;
  ELSIF v_row.owner = p_worker AND v_row.expires_at > now() THEN
    UPDATE radar_pm.leases SET expires_at = now() + (p_seconds || ' seconds')::interval,
      heartbeat_at = now() WHERE key = p_key RETURNING * INTO v_row;
  ELSIF v_row.expires_at > now() THEN
    RETURN NULL;
  ELSE
    UPDATE radar_pm.leases SET owner = p_worker, token = v_row.token + 1,
      expires_at = now() + (p_seconds || ' seconds')::interval, heartbeat_at = now()
      WHERE key = p_key RETURNING * INTO v_row;
  END IF;
  RETURN jsonb_build_object('key', v_row.key, 'worker', v_row.owner, 'token', v_row.token,
    'expires_at_ms', p_now_ms + p_seconds * 1000);
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.renew(
  p_key text, p_worker text, p_token bigint, p_now_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_count integer := 0;
BEGIN
  UPDATE radar_pm.leases SET expires_at = now() + interval '60 seconds', heartbeat_at = now()
   WHERE key = p_key AND owner = p_worker AND token = p_token AND expires_at > now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN jsonb_build_object('ok', v_count > 0, 'expires_at_ms', p_now_ms + 60000);
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.release(p_key text, p_worker text, p_token bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_count integer := 0;
BEGIN
  DELETE FROM radar_pm.leases
   WHERE key = p_key AND owner = p_worker AND token = p_token;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.record_proposal(p_proposal jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_id text; v_decision text;
BEGIN
  v_id := p_proposal->>'proposal_id';
  v_decision := p_proposal->>'decision';
  IF v_id IS NULL OR v_decision NOT IN ('ACCEPTED','REJECTED') THEN
    INSERT INTO radar_pm.rejections(kind, ref, reason, detail)
      VALUES ('proposal', coalesce(v_id,'<null>'), 'PM_PROPOSAL_INVALID', p_proposal);
    RETURN jsonb_build_object('status','rejected','reason','PM_PROPOSAL_INVALID');
  END IF;
  IF EXISTS (SELECT 1 FROM radar_pm.proposals WHERE proposal_id = v_id) THEN
    RETURN jsonb_build_object('status','duplicate');
  END IF;
  INSERT INTO radar_pm.proposals (
    proposal_id, decision, reasons, symbol, side, reference_price, quantity, notional_usd,
    stop_loss_price, tp1_price, tp2_price, tp3_price, initial_risk, trailing_stop_enabled,
    strategy_id, provenance_ref
  ) VALUES (
    v_id, v_decision, coalesce(p_proposal->'reasons', '[]'::jsonb),
    p_proposal->>'symbol', p_proposal->>'side', (p_proposal->>'reference_price')::numeric,
    (p_proposal->>'quantity')::numeric, (p_proposal->>'notional_usd')::numeric,
    (p_proposal->>'stop_loss_price')::numeric, (p_proposal->>'tp1_price')::numeric,
    (p_proposal->>'tp2_price')::numeric, (p_proposal->>'tp3_price')::numeric,
    (p_proposal->>'initial_risk')::numeric, (p_proposal->>'trailing_stop_enabled')::boolean,
    p_proposal->>'strategy_id', p_proposal->>'provenance_ref');
  RETURN jsonb_build_object('status','recorded');
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.open_position(
  p_plan jsonb, p_worker text, p_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  a radar_pm.accounts%ROWTYPE; v_id text; v_side text; v_entry numeric; v_qty numeric;
  v_sl numeric; v_tp1 numeric; v_tp2 numeric; v_tp3 numeric; v_risk numeric;
  v_notional numeric; v_fee numeric; v_slip numeric := 0; v_ref numeric;
BEGIN
  IF NOT radar_pm.fence_valid(p_worker, p_token) THEN
    INSERT INTO radar_pm.rejections(kind, ref, reason, detail)
      VALUES ('position', coalesce(p_plan->>'plan_id','<null>'), 'PM_FENCE_INVALID', p_plan);
    RETURN jsonb_build_object('status','rejected','reason','PM_FENCE_INVALID');
  END IF;
  SELECT * INTO a FROM radar_pm.accounts WHERE id = true;
  IF NOT a.paper_only OR a.live_trading OR a.execute_trade OR a.withdraw
     OR a.autonomy_stage <> 1 OR a.daily_budget_usd <> 0 THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_SAFETY_VIOLATION');
  END IF;
  v_id := p_plan->>'plan_id';
  v_side := p_plan->>'side';
  v_entry := (p_plan->>'entry_price')::numeric;
  v_qty := (p_plan->>'entry_quantity')::numeric;
  v_sl := (p_plan->>'stop_loss_price')::numeric;
  v_tp1 := (p_plan->>'tp1_price')::numeric;
  v_tp2 := (p_plan->>'tp2_price')::numeric;
  v_tp3 := (p_plan->>'tp3_price')::numeric;
  v_risk := (p_plan->>'initial_risk')::numeric;
  v_fee := (p_plan->>'entry_fee_usd')::numeric;
  v_notional := round(v_entry * v_qty, 8);
  IF v_id IS NULL OR v_side NOT IN ('LONG','SHORT')
     OR least(v_entry,v_qty,v_sl,v_tp1,v_tp2,v_tp3,v_risk) <= 0 OR v_fee < 0 THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_PLAN_INVALID');
  END IF;
  IF v_side = 'LONG' THEN
    IF NOT (v_sl < v_entry AND v_entry < v_tp1 AND v_tp1 < v_tp2 AND v_tp2 < v_tp3) THEN
      RETURN jsonb_build_object('status','rejected','reason','PM_LEVELS_INVALID');
    END IF;
  ELSIF NOT (v_sl > v_entry AND v_entry > v_tp1 AND v_tp1 > v_tp2 AND v_tp2 > v_tp3) THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_LEVELS_INVALID');
  END IF;
  IF v_notional > a.starting_cash_usd * 0.1 + 1e-8 OR v_risk * v_qty > a.starting_cash_usd * 0.01 + 1e-8 THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_EXPOSURE_LIMIT');
  END IF;
  IF EXISTS (SELECT 1 FROM radar_pm.positions WHERE plan_id = v_id) THEN
    RETURN jsonb_build_object('status','duplicate');
  END IF;
  SELECT reference_price INTO v_ref FROM radar_pm.proposals WHERE proposal_id = v_id;
  IF v_ref IS NOT NULL THEN v_slip := round(abs(v_entry - v_ref) * v_qty, 8); END IF;
  INSERT INTO radar_pm.positions (
    plan_id, symbol, side, strategy_id, entry_price, entry_quantity, remaining_quantity,
    entry_fee_usd, initial_risk, stop_loss_price, tp1_price, tp2_price, tp3_price,
    tp1_fraction, tp2_fraction, tp3_fraction, trailing_stop_enabled, trailing_stop_price,
    status, closed_stages, provenance_ref, opened_at
  ) VALUES (
    v_id, p_plan->>'symbol', v_side, p_plan->>'strategy_id', v_entry, v_qty, v_qty,
    v_fee, v_risk, v_sl, v_tp1, v_tp2, v_tp3,
    (p_plan->>'tp1_fraction')::numeric, (p_plan->>'tp2_fraction')::numeric,
    (p_plan->>'tp3_fraction')::numeric, (p_plan->>'trailing_stop_enabled')::boolean,
    v_sl, 'OPEN', '[]'::jsonb, p_plan->>'provenance_ref',
    coalesce((p_plan->>'opened_at')::timestamptz, now()));
  UPDATE radar_pm.accounts
     SET cash_usd = cash_usd - v_notional - v_fee,
         fees_usd = fees_usd + v_fee,
         slippage_usd = slippage_usd + v_slip,
         updated_at = now()
   WHERE id = true;
  RETURN jsonb_build_object('status','opened','plan_id',v_id,'notional_usd',v_notional);
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.apply_exits(
  p_plan_id text, p_events jsonb, p_worker text, p_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  a radar_pm.accounts%ROWTYPE; p radar_pm.positions%ROWTYPE; e jsonb;
  v_key text; v_stage text; v_qty numeric; v_exec numeric; v_fee numeric; v_slip numeric;
  v_gross numeric; v_net numeric; v_sign numeric; v_share numeric; v_remaining numeric;
  v_status text; v_stages jsonb; v_accepted jsonb := '[]'::jsonb;
  v_duplicates jsonb := '[]'::jsonb; v_rejected jsonb := '[]'::jsonb;
  v_total_qty numeric := 0; v_total_fee numeric := 0; v_total_slip numeric := 0;
  v_total_net numeric := 0; v_cash numeric := 0; v_reason text;
BEGIN
  IF NOT radar_pm.fence_valid(p_worker, p_token) THEN
    INSERT INTO radar_pm.rejections(kind, ref, reason, detail)
      VALUES ('exit', p_plan_id, 'PM_FENCE_INVALID', p_events);
    RETURN jsonb_build_object('status','rejected','accepted','[]'::jsonb,
      'duplicates','[]'::jsonb,'rejected',jsonb_build_array(jsonb_build_object(
        'idempotency_key','','reason','PM_FENCE_INVALID')),'position',NULL);
  END IF;
  SELECT * INTO a FROM radar_pm.accounts WHERE id = true;
  IF NOT a.paper_only OR a.live_trading OR a.execute_trade OR a.withdraw
     OR a.autonomy_stage <> 1 OR a.daily_budget_usd <> 0 THEN
    RETURN jsonb_build_object('status','rejected','accepted','[]'::jsonb,
      'duplicates','[]'::jsonb,'rejected',jsonb_build_array(jsonb_build_object(
        'idempotency_key','','reason','PM_SAFETY_VIOLATION')),'position',NULL);
  END IF;
  SELECT * INTO p FROM radar_pm.positions WHERE plan_id = p_plan_id FOR UPDATE;
  IF NOT FOUND OR p.status <> 'OPEN' THEN
    RETURN jsonb_build_object('status','rejected','accepted','[]'::jsonb,
      'duplicates','[]'::jsonb,'rejected',jsonb_build_array(jsonb_build_object(
        'idempotency_key','','reason','PM_POSITION_NOT_OPEN')),'position',NULL);
  END IF;
  v_sign := CASE WHEN p.side = 'LONG' THEN 1 ELSE -1 END;
  v_remaining := p.remaining_quantity;
  v_stages := p.closed_stages;

  -- Validation pass: reject the whole batch before any row or balance changes.
  FOR e IN SELECT value FROM jsonb_array_elements(p_events) LOOP
    v_key := e->>'idempotency_key';
    -- Idempotency wins over stage checks: a replayed event is a no-op, not an error.
    IF v_key IS NOT NULL AND EXISTS (
        SELECT 1 FROM radar_pm.exit_events WHERE idempotency_key = v_key) THEN
      v_duplicates := v_duplicates || jsonb_build_array(v_key);
      CONTINUE;
    END IF;
    v_stage := e->>'stage';
    v_qty := (e->>'quantity')::numeric;
    v_exec := (e->>'execution_price')::numeric;
    v_fee := (e->>'fee_usd')::numeric;
    v_slip := (e->>'slippage_usd')::numeric;
    v_gross := (e->>'gross_pnl_usd')::numeric;
    v_net := (e->>'net_pnl_usd')::numeric;
    v_reason := NULL;
    IF v_stage NOT IN ('TP1','TP2','TP3','SL') OR v_qty IS NULL OR v_qty <= 0
       OR v_exec IS NULL OR v_exec <= 0 OR v_fee IS NULL OR v_fee < 0
       OR v_slip IS NULL OR v_slip < 0 OR v_gross IS NULL OR v_net IS NULL THEN
      v_reason := 'PM_EXIT_FIELDS_INVALID';
    ELSIF e->>'plan_id' IS DISTINCT FROM p_plan_id OR e->>'side' IS DISTINCT FROM p.side
       OR e->>'symbol' IS DISTINCT FROM p.symbol THEN
      v_reason := 'PM_EXIT_BINDING_INVALID';
    ELSIF v_stages ? v_stage THEN
      v_reason := 'PM_STAGE_DUPLICATE';
    ELSIF v_qty > v_remaining + 1e-9 THEN
      v_reason := 'PM_EXIT_OVER_CLOSE';
    ELSE
      v_share := round(p.entry_fee_usd * (v_qty / p.entry_quantity), 8);
      IF abs(v_gross - round((v_exec - p.entry_price) * v_qty * v_sign, 8)) > 0.01
         OR abs(v_net - round(v_gross - v_fee - v_share, 8)) > 0.01 THEN
        v_reason := 'PM_EXIT_PNL_MISMATCH';
      END IF;
    END IF;
    IF v_reason IS NOT NULL THEN
      INSERT INTO radar_pm.rejections(kind, ref, reason, detail) VALUES ('exit', v_key, v_reason, e);
      RETURN jsonb_build_object('status','rejected','accepted','[]'::jsonb,
        'duplicates','[]'::jsonb,'rejected',jsonb_build_array(jsonb_build_object(
          'idempotency_key',coalesce(v_key,''),'reason',v_reason)),'position',to_jsonb(p));
    END IF;
  END LOOP;

  -- Idempotency and application pass.
  FOR e IN SELECT value FROM jsonb_array_elements(p_events) LOOP
    v_key := e->>'idempotency_key';
    IF v_duplicates ? v_key OR EXISTS (
        SELECT 1 FROM radar_pm.exit_events WHERE idempotency_key = v_key) THEN
      CONTINUE;
    END IF;
    v_stage := e->>'stage';
    v_qty := (e->>'quantity')::numeric;
    v_exec := (e->>'execution_price')::numeric;
    v_fee := (e->>'fee_usd')::numeric;
    v_slip := (e->>'slippage_usd')::numeric;
    v_net := (e->>'net_pnl_usd')::numeric;
    INSERT INTO radar_pm.exit_events (
      event_id, plan_id, idempotency_key, stage, mark_price, execution_price, quantity,
      fee_usd, slippage_usd, gross_pnl_usd, net_pnl_usd, closed_at, provenance_ref,
      strategy_id, reason
    ) VALUES (
      e->>'event_id', p_plan_id, v_key, v_stage, (e->>'mark_price')::numeric, v_exec, v_qty,
      v_fee, v_slip, (e->>'gross_pnl_usd')::numeric, v_net, (e->>'closed_at')::timestamptz,
      e->>'provenance_ref', e->>'strategy_id', coalesce(e->>'reason','PM_EXIT'));
    v_accepted := v_accepted || jsonb_build_array(v_key);
    v_total_qty := v_total_qty + v_qty;
    v_total_fee := v_total_fee + v_fee;
    v_total_slip := v_total_slip + v_slip;
    v_total_net := v_total_net + v_net;
    v_cash := v_cash + round(v_exec * v_qty - v_fee, 8);
    v_remaining := round(v_remaining - v_qty, 12);
    v_stages := v_stages || jsonb_build_array(v_stage);
    IF v_remaining <= 1e-9 THEN
      v_remaining := 0;
      v_status := CASE WHEN v_stage = 'SL' THEN 'CLOSED_SL' ELSE 'CLOSED_TP' END;
    END IF;
  END LOOP;

  IF jsonb_array_length(v_accepted) = 0 THEN
    RETURN jsonb_build_object('status','duplicate','accepted','[]'::jsonb,
      'duplicates',v_duplicates,'rejected','[]'::jsonb,'position',to_jsonb(p));
  END IF;
  UPDATE radar_pm.positions
     SET remaining_quantity = v_remaining,
         closed_stages = v_stages,
         status = coalesce(v_status, 'OPEN'),
         updated_at = now()
   WHERE plan_id = p_plan_id;
  UPDATE radar_pm.accounts
     SET cash_usd = cash_usd + v_cash,
         fees_usd = fees_usd + v_total_fee,
         slippage_usd = slippage_usd + v_total_slip,
         realized_pnl_usd = realized_pnl_usd + v_total_net,
         updated_at = now()
   WHERE id = true;
  SELECT * INTO p FROM radar_pm.positions WHERE plan_id = p_plan_id;
  RETURN jsonb_build_object('status','applied','accepted',v_accepted,
    'duplicates',v_duplicates,'rejected','[]'::jsonb,'position',to_jsonb(p));
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.set_trailing_stop(
  p_plan_id text, p_price numeric, p_worker text, p_token bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE p radar_pm.positions%ROWTYPE; v_count integer := 0;
BEGIN
  IF NOT radar_pm.fence_valid(p_worker, p_token) THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_FENCE_INVALID');
  END IF;
  SELECT * INTO p FROM radar_pm.positions WHERE plan_id = p_plan_id FOR UPDATE;
  IF NOT FOUND OR p.status <> 'OPEN' THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_POSITION_NOT_OPEN');
  END IF;
  IF NOT p.trailing_stop_enabled THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_TRAILING_DISABLED');
  END IF;
  IF p_price IS NULL OR p_price <= 0 THEN
    RETURN jsonb_build_object('status','rejected','reason','PM_TRAILING_PRICE_INVALID');
  END IF;
  IF p.side = 'LONG' THEN
    IF p_price <= p.trailing_stop_price THEN
      RETURN jsonb_build_object('status','unchanged','reason','PM_TRAILING_NOT_IMPROVED');
    END IF;
  ELSIF p_price >= p.trailing_stop_price THEN
    RETURN jsonb_build_object('status','unchanged','reason','PM_TRAILING_NOT_IMPROVED');
  END IF;
  UPDATE radar_pm.positions SET trailing_stop_price = p_price, updated_at = now()
   WHERE plan_id = p_plan_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN jsonb_build_object('status','updated','reason','PM_TRAILING_RATCHET');
END;
$$;

CREATE OR REPLACE FUNCTION radar_pm.events(p_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.created_at, e.event_id), '[]'::jsonb)
  FROM (
    SELECT * FROM radar_pm.exit_events ORDER BY created_at DESC, event_id DESC
    LIMIT least(greatest(p_limit, 1), 500)
  ) e
$$;

CREATE OR REPLACE FUNCTION radar_pm.dashboard(p_marks jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'account', radar_pm.safety(),
    'equity_usd', round(a.cash_usd + coalesce((
      SELECT sum((coalesce((p_marks->>x.symbol)::numeric, x.entry_price) - x.entry_price)
        * x.remaining_quantity * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END
        - x.entry_fee_usd * (x.remaining_quantity / x.entry_quantity))
      FROM radar_pm.positions x WHERE x.status = 'OPEN'), 0), 8),
    'positions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'plan_id', x.plan_id, 'symbol', x.symbol, 'side', x.side, 'status', x.status,
        'entry_price', x.entry_price, 'mark_price', coalesce((p_marks->>x.symbol)::numeric, x.entry_price),
        'remaining_quantity', x.remaining_quantity, 'stop_loss_price', x.stop_loss_price,
        'tp1_price', x.tp1_price, 'tp2_price', x.tp2_price, 'tp3_price', x.tp3_price,
        'progress_pct', jsonb_build_array(
          round(least(greatest(((coalesce((p_marks->>x.symbol)::numeric, x.entry_price) - x.entry_price)
            * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END)
            / nullif((x.tp1_price - x.entry_price) * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END, 0), 0), 1) * 100, 2),
          round(least(greatest(((coalesce((p_marks->>x.symbol)::numeric, x.entry_price) - x.entry_price)
            * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END)
            / nullif((x.tp2_price - x.entry_price) * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END, 0), 0), 1) * 100, 2),
          round(least(greatest(((coalesce((p_marks->>x.symbol)::numeric, x.entry_price) - x.entry_price)
            * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END)
            / nullif((x.tp3_price - x.entry_price) * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END, 0), 0), 1) * 100, 2)),
        'realized_pnl_usd', coalesce((SELECT sum(e.net_pnl_usd) FROM radar_pm.exit_events e
          WHERE e.plan_id = x.plan_id), 0),
        'unrealized_pnl_usd', round(((coalesce((p_marks->>x.symbol)::numeric, x.entry_price) - x.entry_price)
          * x.remaining_quantity * CASE WHEN x.side = 'LONG' THEN 1 ELSE -1 END
          - x.entry_fee_usd * (x.remaining_quantity / x.entry_quantity)), 8),
        'trailing_stop_enabled', x.trailing_stop_enabled,
        'reason', x.status)
      ORDER BY x.plan_id) FROM radar_pm.positions x WHERE x.status = 'OPEN'), '[]'::jsonb),
    'events', radar_pm.events(500),
    'reasons', '[]'::jsonb)
  FROM radar_pm.accounts a WHERE a.id = true
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'radar_pm_runtime') THEN
    CREATE ROLE radar_pm_runtime NOLOGIN;
  END IF;
END;
$$;

REVOKE ALL ON SCHEMA radar_pm FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA radar_pm TO radar_pm_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA radar_pm TO radar_pm_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA radar_pm FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA radar_pm FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
