'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const migration = read('supabase/nexus-migrations/20261207_0017_nexus_quant_ict_scanner.sql');
const renameMigration = read('supabase/nexus-migrations/20261208_0018_quant_universe_scan_task_type.sql');
const runtime = read('supabase/functions/nexus-agent-runtime/index.ts');
const scheduler = read('supabase/functions/nexus-scheduled-worker/index.ts');
const quantChat = read('supabase/functions/nexus-chat/index.ts');

test('ICT universe scan has its own proposal-only quant.universe_scan task contract', () => {
  assert.match(renameMigration, /quant\.universe_scan/);
  assert.match(renameMigration, /nexus_enqueue_task/);
  assert.ok(renameMigration.includes("if p_task_type not in ('knowledge.ingest','knowledge.approve','system.healthcheck','quant.analyze','quant.universe_scan')"));
  assert.match(renameMigration, /nexus_claim_task/);
  assert.match(renameMigration, /nexus_enqueue_due_ict_scan_tasks/);
  assert.match(renameMigration, /nexus_store_ict_universe_scan/);
  assert.ok(renameMigration.includes("task_type in (''quant.analyze'',''quant.universe_scan'')"));
  assert.match(migration, /permission_profile_id in \('quant-proposal-only-v1','quant-research-readonly-v1'\)/);
  assert.match(migration, /execute_trade'='false'/);
  assert.match(migration, /paper_trade'='false'/);
  assert.match(migration, /withdraw'='false'/);
  assert.match(runtime, /task\.task_type === "quant\.universe_scan"/);
  assert.match(runtime, /universe_scan_task_contract_mismatch/);
  assert.match(runtime, /detail = "quant\.universe_scan:"/);
  assert.match(runtime, /"quant\.analyze"/);
});

test('ICT worker scans bounded Binance USD-M candidates with six closed-candle intervals', () => {
  assert.match(runtime, /selectUsdmPerpetualUniverse/);
  assert.match(runtime, /maxSymbols: 5/);
  assert.match(runtime, /minQuoteVolumeUsd: 5000000/);
  assert.match(runtime, /universe_offset/);
  assert.match(runtime, /closed_bar_open/);
  assert.match(runtime, /SCHEDULED_CANDLE_NOT_FOUND/);
  assert.match(migration, /BINANCE_RATE_LIMITED_COOLDOWN/);
  assert.match(runtime, /futuresUrl\(scanSource, "\/fapi\/v1\/klines"/);
  assert.doesNotMatch(runtime, /fapi\.binance\.com/);
  assert.match(runtime, /signal: AbortSignal\.timeout\(8000\)/);
  assert.match(runtime, /mapBounded\(candidates, 10/);
  assert.match(runtime, /nexus_store_ict_universe_scan/);
  assert.match(runtime, /BINANCE_RATE_LIMITED_COOLDOWN/);
  const ict = read('supabase/functions/nexus-quant-agent/ict.js');
  for (const tf of ['M5','M15','H1','H4','D1','W1']) assert.match(ict, new RegExp(tf + ':'));
  assert.match(ict, /closedCandleAt/);
  assert.match(ict, /HEURISTIC_NOT_PROBABILITY/);
  assert.ok(migration.includes("date_trunc('week',v_now at time zone 'UTC')"));
});

test('cron validates its private token, schedules ICT, then drains the canonical queue', () => {
  const auth = scheduler.indexOf('valid !== true');
  const ict = scheduler.indexOf('nexus_enqueue_due_ict_scan_tasks');
  const quant = scheduler.indexOf('nexus_enqueue_due_quant_tasks');
  const worker = scheduler.indexOf('/functions/v1/nexus-agent-runtime');
  assert.ok(auth >= 0 && auth < ict && ict < quant && quant < worker);
  assert.match(scheduler, /x-nexus-ict-scheduler-enqueued/);
  assert.match(scheduler, /quant_scheduler_unavailable/);
});

test('authenticated NEXUS action reads a bounded timeframe result without exposing writes', () => {
  assert.match(quantChat, /action==="quant_ict_scanner"/);
  assert.match(quantChat, /invalid_ict_timeframe/);
  assert.match(quantChat, /nexus_get_quant_ict_scanner/);
  assert.match(quantChat, /Math\.min\(500/);
});

test('ICT persistence is private, fenced, bounded and has no order or withdrawal path', () => {
  assert.match(migration, /create table nexus\.quant_ict_scans/i);
  assert.match(migration, /create table nexus\.quant_ict_scan_candidates/i);
  assert.match(migration, /create table nexus\.quant_ict_scan_results/i);
  assert.match(migration, /unique\(scan_id,symbol\)/);
  assert.match(migration, /for update of t/i);
  assert.match(migration, /force row level security/i);
  assert.match(migration, /grant execute on function public\.nexus_store_ict_universe_scan[\s\S]*to service_role/i);
  const start = runtime.indexOf('parsed.schema_version === "ict-universe-scan.v1"');
  const end = runtime.indexOf('} else {', start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(runtime.slice(start, end), /placeOrder|createOrder|withdraw|paper\.cycle/i);
});
