-- Additive, proposal-only durable state for the SL/TP Protection Engine.
-- This migration is NOT applied to production by this PR; CI applies it only to
-- the disposable PostgreSQL service. No scheduler, credential or runtime
-- control is created or enabled here.
BEGIN;

CREATE SCHEMA IF NOT EXISTS radar_protection;

CREATE TABLE IF NOT EXISTS radar_protection.positions (
  position_key text PRIMARY KEY,
  schema_version smallint NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  state jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 0,
  lease_owner text,
  lease_expires_at timestamptz,
  fencing_token bigint NOT NULL DEFAULT 0,
  heartbeat_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  circuit_open_until_ms bigint NOT NULL DEFAULT 0,
  paused boolean NOT NULL DEFAULT false,
  kill_switch boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS radar_protection.order_intents (
  client_order_id text PRIMARY KEY,
  position_key text NOT NULL REFERENCES radar_protection.positions(position_key) ON DELETE CASCADE,
  generation integer NOT NULL DEFAULT 0,
  role text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
  result_ack jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS radar_protection.audit_events (
  event_id text PRIMARY KEY,
  position_key text NOT NULL,
  at timestamptz NOT NULL,
  actor text NOT NULL,
  state_from text NOT NULL,
  state_to text NOT NULL,
  policy_id text,
  request_id text NOT NULL,
  action text NOT NULL,
  decision text NOT NULL,
  reasons jsonb NOT NULL,
  evidence jsonb,
  provenance_ref text NOT NULL,
  redacted boolean NOT NULL CHECK (redacted),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS radar_protection.dead_letter (
  id bigserial PRIMARY KEY,
  position_key text NOT NULL,
  error_code text NOT NULL,
  error_summary text NOT NULL,
  state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION radar_protection.reject_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only';
END;
$$;

DROP TRIGGER IF EXISTS audit_events_append_only ON radar_protection.audit_events;
CREATE TRIGGER audit_events_append_only
BEFORE UPDATE OR DELETE ON radar_protection.audit_events
FOR EACH ROW EXECUTE FUNCTION radar_protection.reject_audit_mutation();

ALTER TABLE radar_protection.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.positions FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.order_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.order_intents FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.audit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.dead_letter ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_protection.dead_letter FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION radar_protection.initialize_state(p_key text, p_state jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO radar_protection.positions (position_key, state, revision, kill_switch, paused)
  VALUES (p_key, p_state, 0,
    COALESCE((p_state->>'kill_switch')::boolean, true),
    COALESCE((p_state->>'paused')::boolean, false))
  ON CONFLICT (position_key) DO NOTHING;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION radar_protection.load_state(p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT state FROM radar_protection.positions WHERE position_key = p_key;
$$;

CREATE OR REPLACE FUNCTION radar_protection.load_checkpoint(p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('state', state, 'revision', revision)
    FROM radar_protection.positions WHERE position_key = p_key;
$$;

-- Compare-and-swap: a stale revision can never overwrite newer state.
CREATE OR REPLACE FUNCTION radar_protection.save_state(
  p_key text, p_state jsonb, p_expected_revision bigint,
  p_worker text DEFAULT NULL, p_fencing_token bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_revision bigint;
BEGIN
  -- When the caller supplies lease identity, a stale worker can never write
  -- state owned by a newer lease. Legacy three-argument callers keep CAS-only
  -- semantics for compatibility; production store callers always fence.
  IF (p_worker IS NOT NULL OR p_fencing_token IS NOT NULL)
     AND (p_worker IS NULL OR p_fencing_token IS NULL) THEN
    RETURN NULL;
  END IF;
  IF p_worker IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM radar_protection.positions
     WHERE position_key=p_key AND lease_owner=p_worker
       AND fencing_token=p_fencing_token AND lease_expires_at>now()) THEN
    RETURN NULL;
  END IF;
  -- The fence must be part of the UPDATE predicate, not only the pre-check
  -- above. Under READ COMMITTED a concurrent claim can rotate the token and
  -- owner between the pre-check and this statement; re-validating in the same
  -- UPDATE makes a stale worker's compare-and-swap fail atomically.
  UPDATE radar_protection.positions
     SET state = p_state,
         revision = revision + 1,
         kill_switch = COALESCE((p_state->>'kill_switch')::boolean, true),
         paused = COALESCE((p_state->>'paused')::boolean, false),
         consecutive_failures = COALESCE((p_state->>'consecutive_failures')::integer, 0),
         circuit_open_until_ms = COALESCE((p_state->>'circuit_open_until_ms')::bigint, 0),
         heartbeat_at = CASE WHEN p_state ? 'last_heartbeat_at'
           THEN (p_state->>'last_heartbeat_at')::timestamptz ELSE heartbeat_at END,
         updated_at = now()
   WHERE position_key = p_key AND revision = p_expected_revision
     AND (
       p_worker IS NULL
       OR (lease_owner = p_worker
           AND fencing_token = p_fencing_token
           AND lease_expires_at > now())
     )
  RETURNING revision INTO v_revision;
  RETURN v_revision;
END;
$$;

CREATE OR REPLACE FUNCTION radar_protection.claim_position(
  p_key text, p_worker text, p_lease_seconds integer)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_token bigint;
BEGIN
  IF p_lease_seconds < 15 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'lease seconds out of range';
  END IF;
  UPDATE radar_protection.positions
     SET lease_owner = p_worker,
         lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval,
         fencing_token = fencing_token + 1,
         updated_at = now()
   WHERE position_key = p_key
     AND (lease_owner IS NULL OR lease_expires_at < now() OR lease_owner = p_worker)
  RETURNING fencing_token INTO v_token;
  RETURN v_token;
END;
$$;

CREATE OR REPLACE FUNCTION radar_protection.heartbeat_position(
  p_key text, p_worker text, p_token bigint, p_lease_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_lease_seconds < 15 OR p_lease_seconds > 300 THEN RETURN false; END IF;
  UPDATE radar_protection.positions
     SET lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval,
         heartbeat_at = now()
   WHERE position_key = p_key AND lease_owner = p_worker
     AND fencing_token = p_token AND lease_expires_at >= now();
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION radar_protection.release_position(
  p_key text, p_worker text, p_token bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE radar_protection.positions
     SET lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE position_key = p_key AND lease_owner = p_worker AND fencing_token = p_token;
  RETURN FOUND;
END;
$$;

-- First acknowledgement wins; duplicate clientOrderId never creates a new row.
CREATE OR REPLACE FUNCTION radar_protection.mark_idempotency(
  p_key text, p_client_order_id text, p_generation integer, p_role text,
  p_status text, p_ack jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO radar_protection.order_intents
    (client_order_id, position_key, generation, role, status, result_ack)
  VALUES (p_client_order_id, p_key, p_generation, p_role, p_status, p_ack)
  ON CONFLICT (client_order_id) DO NOTHING;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION radar_protection.append_audit(
  p_event_id text, p_key text, p_at timestamptz, p_actor text,
  p_from text, p_to text, p_policy_id text, p_request_id text, p_action text,
  p_decision text, p_reasons jsonb, p_evidence jsonb, p_provenance text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO radar_protection.audit_events
    (event_id, position_key, at, actor, state_from, state_to, policy_id,
     request_id, action, decision, reasons, evidence, provenance_ref, redacted)
  VALUES (p_event_id, p_key, p_at, p_actor, p_from, p_to, p_policy_id,
    p_request_id, p_action, p_decision, p_reasons, p_evidence, p_provenance, true);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION radar_protection.dead_letter(
  p_key text, p_error_code text, p_error_summary text, p_state jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO radar_protection.dead_letter (position_key, error_code, error_summary, state)
  VALUES (p_key, p_error_code, p_error_summary, p_state);
  RETURN true;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'radar_protection_runtime') THEN
    CREATE ROLE radar_protection_runtime NOLOGIN;
  END IF;
END;
$$;

REVOKE ALL ON SCHEMA radar_protection FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA radar_protection TO radar_protection_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA radar_protection TO radar_protection_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA radar_protection FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
