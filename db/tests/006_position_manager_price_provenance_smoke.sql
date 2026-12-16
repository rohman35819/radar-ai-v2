-- Disposable PostgreSQL smoke for the PM public-price provenance bridge.
-- The digest below is SHA-256 over the canonical signed observation fields.
BEGIN;

DO $$
DECLARE
  v_hash text := 'eeeb4b2abfa45666365332ed32501b6e06e8d1e24f89495f467f14bf087067c9';
  v_obs jsonb; v_result jsonb; v_rows integer;
BEGIN
  v_obs := jsonb_build_object(
    'schema_version','market-observation.v1','source','binance:ticker',
    'symbol','BTCUSDT','interval','24h','entity_type','ticker',
    'observed_at','2026-12-14T00:00:00.000Z','received_at','2026-12-14T00:00:01.000Z',
    'is_complete',true,'freshness','fresh',
    'payload',jsonb_build_object('observed_at','2026-12-14T00:00:00.000Z','price',100),
    'checksum',v_hash,'provenance_ref',v_hash,'payload_hash',v_hash);

  v_result := radar_market.record_pm_observation(v_obs);
  IF (v_result->>'status') <> 'recorded' THEN RAISE EXCEPTION 'observation not recorded: %', v_result; END IF;
  v_result := radar_market.record_pm_observation(v_obs);
  IF (v_result->>'status') <> 'duplicate' THEN RAISE EXCEPTION 'replay not idempotent: %', v_result; END IF;
  SELECT count(*) INTO v_rows FROM radar_market.market_observations
   WHERE source = 'binance:ticker' AND entity_id = 'BTCUSDT';
  IF v_rows <> 1 THEN RAISE EXCEPTION 'observation stored twice'; END IF;
  IF NOT EXISTS (SELECT 1 FROM radar_market.market_observations
     WHERE entity_id='BTCUSDT' AND payload_hash=v_hash
       AND payload->>'price'='100' AND schema_version=1) THEN
    RAISE EXCEPTION 'stored observation lost provenance or payload';
  END IF;

  BEGIN
    PERFORM radar_market.record_pm_observation(v_obs || jsonb_build_object('checksum','0' || repeat('a',63)));
    RAISE EXCEPTION 'tampered checksum accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'pm_observation_provenance_invalid%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM radar_market.record_pm_observation(v_obs || jsonb_build_object(
      'payload_hash',repeat('b',64),'observed_at','2026-12-14T00:00:05.000Z'));
    RAISE EXCEPTION 'invalid digest accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'pm_observation_provenance_invalid%' THEN RAISE; END IF;
  END;

  BEGIN
    SET LOCAL ROLE anon;
    BEGIN
      PERFORM radar_market.record_pm_observation(v_obs);
      RAISE EXCEPTION 'anonymous role executed private provenance RPC';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END;
END $$;
RESET ROLE;

ROLLBACK;
