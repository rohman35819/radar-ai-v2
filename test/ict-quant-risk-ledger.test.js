'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('RISK-01: additive ledger migration enforces sizing, provenance and freshness', () => {
  const migration = read('supabase/nexus-migrations/20261216_0023_ict_quant_risk_ledger.sql');
  for (const token of [
    'add column if not exists notional_usd',
    'add column if not exists quantity',
    'add column if not exists risk_snapshot',
    'TRADE_PLAN_SIZE_INVALID',
    'TRADE_PLAN_SIZE_EXCEEDS_VIRTUAL_CAP',
    'TRADE_PLAN_SIZE_INCONSISTENT',
    'QUANT_PROVENANCE_INVALID',
    'QUANT_AS_OF_STALE',
    'QUANT_FORMULA_COVERAGE_INVALID',
    'QUANT_MARKET_DATA_STALE',
    "coalesce((v_quality->>'coverage_pass')::boolean,false) is not true",
    "coalesce((v_market->>'data_fresh')::boolean,false) is not true",
    "p_quant_result->'safety'->>'orders_created' is distinct from 'false'",
    'on conflict do nothing returning id into v_id',
    'grant execute on function public.nexus_record_ict_quant_decision',
  ]) assert.ok(migration.includes(token), `missing ledger guard: ${token}`);
  assert.doesNotMatch(migration, /0\.65|0\.60/, 'must not change Quant thresholds');
});

test('RISK-02: integration proof uses real public ICT data and a labelled fixture', () => {
  const script = read('scripts/ict-quant-risk-ledger-proof.mjs');
  assert.match(script, /data-api\.binance\.vision/);
  assert.match(script, /REAL_ICT_NOT_SIGNAL_READY/);
  assert.match(script, /TECHNICAL_INTEGRATION_FIXTURE/);
  assert.match(script, /nexus_enqueue_due_ict_quant_tasks/);
  assert.match(script, /nexus_record_ict_quant_decision/);
  assert.match(script, /TRADE_PLAN_GEOMETRY_INVALID/);
  assert.match(script, /TRADE_PLAN_SIZE_EXCEEDS_VIRTUAL_CAP/);
  assert.match(script, /QUANT_AS_OF_STALE/);
  assert.match(script, /QUANT_SAFETY_CONTRACT_INVALID/);
  assert.match(script, /refusing non-disposable database/);
  assert.doesNotMatch(script, /apiKey|privateKey|withdraw\s*\(|placeOrder|createOrder/);
});

test('RISK-03: public klines fixture has source, checksum and real SIGNAL_READY shape', () => {
  const fixture = JSON.parse(read('test/fixtures/btcusdt-w1-public-klines-20261216.json'));
  assert.match(fixture.source, /^https:\/\/data-api\.binance\.vision\//);
  assert.ok(fixture.fetched_at && !Number.isNaN(Date.parse(fixture.fetched_at)));
  assert.equal(fixture.timeframe, 'W1');
  assert.equal(fixture.symbol, 'BTCUSDT');
  const digest = `${fixture.candles.length}-${crypto.createHash('sha256')
    .update(JSON.stringify(fixture.candles)).digest('hex')}`;
  assert.equal(digest, fixture.sha256);
  assert.ok(fixture.candles.length >= 100);
  for (const candle of fixture.candles) {
    assert.deepEqual(Object.keys(candle).sort(),
      ['close', 'closeTime', 'high', 'low', 'open', 'openTime', 'volume']);
  }
});

test('RISK-04: proof is wired into exact-head CI after the ledger migration', () => {
  const workflows = [
    read('.github/workflows/test.yml'),
    read('.github/workflows/ict-quant-bridge-proof.yml'),
  ].join('\n');
  assert.match(workflows, /20261216_0023_ict_quant_risk_ledger\.sql/);
  assert.match(workflows, /node scripts\/ict-quant-risk-ledger-proof\.mjs/);
  assert.match(workflows, /RADAR_TEST_PG_URL: postgres:\/\/radar_test/);
});
