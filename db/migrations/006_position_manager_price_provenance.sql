-- Additive: append-only provenance bridge from the paper Position Manager's
-- public price ticks into the existing radar_market.market_observations table.
-- Disposable PostgreSQL only in CI. No production apply, no live order path.
BEGIN;

-- Verify at the trust boundary (TypeScript) before calling this function:
-- the digest must be a canonical SHA-256 of the signed observation fields and
-- provenance_ref must equal it. SQL stores the digest immutably.
CREATE OR REPLACE FUNCTION radar_market.record_pm_observation(p_observation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_source text := p_observation->>'source';
  v_observed_at timestamptz;
  v_hash text := p_observation->>'payload_hash';
  v_payload jsonb := p_observation->'payload';
  v_id bigint;
BEGIN
  IF v_source IS DISTINCT FROM 'binance:ticker'
     OR p_observation->>'schema_version' IS DISTINCT FROM 'market-observation.v1'
     OR p_observation->>'entity_type' IS DISTINCT FROM 'ticker'
     OR p_observation->>'interval' IS DISTINCT FROM '24h' THEN
    RAISE EXCEPTION 'pm_observation_contract_invalid';
  END IF;
  IF v_hash IS NULL OR v_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'pm_observation_hash_invalid';
  END IF;
  IF v_payload IS NULL OR jsonb_typeof(v_payload) <> 'object'
     OR octet_length(v_payload::text) > 16384
     OR p_observation->>'checksum' IS DISTINCT FROM v_hash
     OR p_observation->>'provenance_ref' IS DISTINCT FROM v_hash THEN
    RAISE EXCEPTION 'pm_observation_provenance_invalid';
  END IF;
  IF p_observation->>'is_complete' IS DISTINCT FROM 'true'
     OR p_observation->>'freshness' IS DISTINCT FROM 'fresh' THEN
    RAISE EXCEPTION 'pm_observation_incomplete';
  END IF;
  BEGIN
    v_observed_at := (p_observation->>'observed_at')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'pm_observation_time_invalid';
  END;
  INSERT INTO radar_market.market_observations (
    source, entity_type, entity_id, observed_at, source_updated_at,
    schema_version, payload, payload_hash
  ) VALUES (
    v_source, 'ticker', p_observation->>'symbol', v_observed_at, v_observed_at,
    1, v_payload, v_hash
  )
  ON CONFLICT (source, entity_type, entity_id, observed_at, payload_hash) DO NOTHING
  RETURNING observation_id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status','duplicate');
  END IF;
  RETURN jsonb_build_object('status','recorded','observation_id',v_id);
END;
$$;

REVOKE ALL ON FUNCTION radar_market.record_pm_observation(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION radar_market.record_pm_observation(jsonb) TO service_role;

COMMIT;
