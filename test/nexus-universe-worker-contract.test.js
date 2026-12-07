'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const migration = read('supabase/nexus-migrations/20261207_0016_nexus_quant_universe_scan.sql');
const runtime = read('supabase/functions/nexus-agent-runtime/index.ts');
const scheduler = read('supabase/functions/nexus-scheduled-worker/index.ts');

test('universe scan is allowlisted and assigned only to the approved proposal-only Division 04 agent', () => {
  assert.match(migration, /'quant\.universe_scan'/);
  assert.match(migration, /permission_profile_id='quant-proposal-only-v1'/);
  assert.match(migration, /capability_manifest->>'execute_trade'='false'/);
  assert.match(migration, /capability_manifest->>'paper_trade'='false'/);
  assert.match(migration, /capability_manifest->>'withdraw'='false'/);
});

test('worker uses public Binance USD-M market endpoints and bounded top-50 selector', () => {
  assert.match(runtime, /selectUsdmPerpetualUniverse/);
  assert.match(runtime, /https:\/\/fapi\.binance\.com\/fapi\/v1\/exchangeInfo/);
  assert.match(runtime, /https:\/\/fapi\.binance\.com\/fapi\/v1\/ticker\/24hr/);
  assert.match(runtime, /maxSymbols: 50/);
  assert.match(runtime, /minQuoteVolumeUsd: 5000000/);
  assert.match(runtime, /nexus_store_universe_scan/);
});

test('cron enqueue is minute-idempotent and migration keeps persistence in private nexus schema', () => {
  assert.match(scheduler, /nexus_enqueue_due_ict_scan_tasks/);
  assert.match(scheduler, /nexus_enqueue_due_quant_tasks/);
  assert.match(scheduler, /nexus_enqueue_due_ict_scan_tasks/);
  assert.match(scheduler, /x-nexus-ict-scheduler-enqueued/);
  assert.match(migration, /create table if not exists nexus\.quant_universe_scans/i);
  assert.match(migration, /create table if not exists nexus\.quant_universe_scan_candidates/i);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /force row level security/i);
  assert.match(migration, /for update of t/i);
});

test('universe worker path does not enable paper/testnet/live order execution', () => {
  assert.doesNotMatch(runtime.slice(runtime.indexOf('if (task.task_type === "quant.universe_scan")'), runtime.indexOf('} else if (task.task_type === "system.healthcheck")')), /paper\.cycle|testnet|placeOrder|execute_trade/i);
});
