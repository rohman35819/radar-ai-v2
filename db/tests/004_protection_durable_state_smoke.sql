-- Disposable PostgreSQL 16 smoke test for the proposal-only protection store.
BEGIN;

DO $$
DECLARE
  k text := 'BTCUSDT|LONG|one-way';
  s jsonb := '{"schema_version":1,"position_key":"BTCUSDT|LONG|one-way","state":"FIXED_PROTECTED","kill_switch":false,"paused":false,"consecutive_failures":0,"circuit_open_until_ms":0,"last_heartbeat_at":"2026-12-04T00:00:00Z"}'::jsonb;
  rev bigint; stale bigint; tok_a bigint; tok_b bigint; ok boolean;
BEGIN
  IF NOT radar_protection.initialize_state(k, s) THEN RAISE EXCEPTION 'initialize failed'; END IF;
  IF radar_protection.load_state(k) IS DISTINCT FROM s THEN RAISE EXCEPTION 'load mismatch'; END IF;
  IF radar_protection.initialize_state(k, '{}'::jsonb) THEN RAISE EXCEPTION 'duplicate init accepted'; END IF;

  rev := radar_protection.save_state(k, s, 0);
  IF rev <> 1 THEN RAISE EXCEPTION 'CAS save failed'; END IF;
  stale := radar_protection.save_state(k, s, 0);
  IF stale IS NOT NULL THEN RAISE EXCEPTION 'stale revision accepted'; END IF;

  tok_a := radar_protection.claim_position(k, 'worker-a', 60);
  IF tok_a IS NULL OR tok_a < 1 THEN RAISE EXCEPTION 'lease claim failed'; END IF;
  IF radar_protection.claim_position(k, 'worker-b', 60) IS NOT NULL THEN RAISE EXCEPTION 'second worker claimed same position'; END IF;
  IF radar_protection.heartbeat_position(k, 'worker-a', tok_a + 1, 60) THEN RAISE EXCEPTION 'stale heartbeat accepted'; END IF;
  IF NOT radar_protection.heartbeat_position(k, 'worker-a', tok_a, 60) THEN RAISE EXCEPTION 'valid heartbeat rejected'; END IF;
  IF NOT radar_protection.release_position(k, 'worker-a', tok_a) THEN RAISE EXCEPTION 'valid release rejected'; END IF;
  tok_b := radar_protection.claim_position(k, 'worker-b', 60);
  IF tok_b IS NULL OR tok_b <= tok_a THEN RAISE EXCEPTION 'fencing token not rotated'; END IF;
  IF radar_protection.heartbeat_position(k, 'worker-a', tok_a, 60) THEN RAISE EXCEPTION 'old token after takeover'; END IF;
  IF radar_protection.save_state(k, s, 1, 'worker-a', tok_a) IS NOT NULL THEN RAISE EXCEPTION 'stale worker wrote state'; END IF;
  IF radar_protection.save_state(k, s, 1, 'worker-b', tok_b + 1) IS NOT NULL THEN RAISE EXCEPTION 'stale fencing token wrote state'; END IF;
  rev := radar_protection.save_state(k, s, 1, 'worker-b', tok_b);
  IF rev <> 2 THEN RAISE EXCEPTION 'valid fenced save failed'; END IF;
  IF radar_protection.save_state(k, s, 2, 'worker-b') IS NOT NULL THEN RAISE EXCEPTION 'partial fence identity accepted'; END IF;
  IF radar_protection.save_state(k, s, 2, NULL, tok_b) IS NOT NULL THEN RAISE EXCEPTION 'partial fence token accepted'; END IF;

  -- A lease that expired after the pre-check must still be rejected by the
  -- atomic UPDATE predicate, not only by the early NOT EXISTS guard.
  UPDATE radar_protection.positions
     SET lease_expires_at = now() - interval '1 second'
   WHERE position_key = k;
  IF radar_protection.save_state(k, s, 2, 'worker-b', tok_b) IS NOT NULL THEN RAISE EXCEPTION 'expired lease wrote state'; END IF;
  IF (SELECT revision FROM radar_protection.positions WHERE position_key = k) <> 2 THEN RAISE EXCEPTION 'expired lease mutated state'; END IF;

  IF NOT radar_protection.mark_idempotency(k, 'RDRTEST', 1, 'stop_loss', 'completed', '{"status":"accepted"}'::jsonb) THEN RAISE EXCEPTION 'idempotency insert failed'; END IF;
  IF radar_protection.mark_idempotency(k, 'RDRTEST', 2, 'stop_loss', 'failed', '{"status":"rejected"}'::jsonb) THEN RAISE EXCEPTION 'duplicate idempotency accepted'; END IF;
  IF (SELECT status FROM radar_protection.order_intents WHERE client_order_id='RDRTEST') <> 'completed' THEN RAISE EXCEPTION 'first ack overwritten'; END IF;

  ok := radar_protection.append_audit('evt-1', k, now(), 'watchdog', 'FIXED_PROTECTED',
    'RUNNER_ARMING', 'POL-1', 'req-1', 'apply_ai_stop_proposal', 'accepted',
    '[]'::jsonb, NULL, 'fixture://issue-260');
  IF NOT ok OR (SELECT count(*) FROM radar_protection.audit_events) <> 1 THEN RAISE EXCEPTION 'audit append failed'; END IF;

  BEGIN
    UPDATE radar_protection.audit_events SET decision = 'rejected' WHERE event_id='evt-1';
    RAISE EXCEPTION 'audit mutation was allowed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'audit events are append-only%' THEN RAISE; END IF;
  END;

  IF NOT radar_protection.dead_letter(k, 'ACK_TIMEOUT', 'bounded retries exhausted', s) THEN RAISE EXCEPTION 'dead letter failed'; END IF;
  IF (SELECT count(*) FROM radar_protection.dead_letter) <> 1 THEN RAISE EXCEPTION 'dead letter count failed'; END IF;
END $$;

ROLLBACK;
