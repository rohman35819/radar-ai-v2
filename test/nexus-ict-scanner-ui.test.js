'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('Quant page exposes six ICT timeframe groups and the live result host', () => {
  const html = read('public/quant.html');
  for (const timeframe of ['M5','M15','H1','H4','D1','W1']) assert.match(html, new RegExp('data-timeframe="' + timeframe + '"'));
  assert.match(html, /id="ict-results"/);
  assert.match(html, /quant-ict\.js/);
});

test('ICT UI uses the existing anonymous NEXUS session and authenticated read-only action', () => {
  const ui = read('public/quant-ict.js');
  assert.match(ui, /radar-nexus-auth-session-v1/);
  assert.match(ui, /authRequest\('signup'/);
  assert.match(ui, /action: 'quant_ict_scanner'/);
  assert.match(ui, /let showAll = true/);
  assert.match(ui, /ict-state/);
  assert.match(ui, /'Authorization': 'Bearer '/);
  assert.doesNotMatch(ui, /apiSecret|secretKey|placeOrder|withdraw/i);
});

test('NEXUS read action is authenticated, timeframe allowlisted and bounded', () => {
  const edge = read('supabase/functions/nexus-chat/index.ts');
  assert.match(edge, /action==="quant_ict_scanner"/);
  assert.match(edge, /invalid_ict_timeframe/);
  assert.match(edge, /nexus_get_quant_ict_scanner/);
  assert.match(edge, /Math\.min\(500/);
});

test('ICT card reports timeframe, structure, stale/failed reason and provenance', () => {
  const ui = read('public/quant-ict.js');
  const edge = read('supabase/functions/nexus-chat/index.ts');
  const migration = read('supabase/nexus-migrations/20261208_0020_quant_ict_scanner_read_and_history.sql');
  assert.match(ui, /String\(item\.timeframe \|\| activeTimeframe\)/);
  assert.match(ui, /structure\.dealingRange\?\.location/);
  assert.match(ui, /'Alasan data: ' \+ String\(details\.reason\)/);
  assert.match(ui, /' siklus tersimpan · jendela '/);
  assert.match(ui, /QUEUED:'ANTRIAN'/);
  assert.match(ui, /LABELS\.QUEUED \+ ' · Belum ada hasil tersimpan/);
  assert.match(edge, /action==="quant_ict_scanner"/);
  assert.match(migration, /'symbol',latest\.symbol,'timeframe',p_timeframe/);
});

test('ICT UI exposes bounded scan history from an authenticated read-only action', () => {
  const html = read('public/quant.html');
  const ui = read('public/quant-ict.js');
  const edge = read('supabase/functions/nexus-chat/index.ts');
  assert.match(html, /id="ict-history"/);
  assert.match(ui, /action: 'quant_ict_scan_history'/);
  assert.match(ui, /limit: 20/);
  assert.doesNotMatch(ui, /placeOrder|withdraw|apiSecret/i);
  assert.match(edge, /action==="quant_ict_scan_history"/);
  assert.match(edge, /nexus_list_quant_ict_scans/);
  assert.match(edge, /Math\.min\(50/);
});

test('Scanner read shows latest result per symbol across rotating batches up to 500 rows', () => {
  const migration = read('supabase/nexus-migrations/20261208_0020_quant_ict_scanner_read_and_history.sql');
  const smoke = read('supabase/nexus-migrations/tests/20261208_0020_quant_ict_scanner_read_and_history_smoke.sql');
  assert.match(migration, /distinct on \(r\.symbol\)/);
  assert.match(migration, /least\(coalesce\(p_limit,5\),500\)/);
  assert.match(migration, /interval '14 days'/);
  assert.match(migration, /create or replace function public\.nexus_list_quant_ict_scans/);
  assert.match(migration, /grant execute on function public\.nexus_list_quant_ict_scans\(text,integer\) to service_role/);
  assert.match(smoke, /latest-per-symbol read failed/);
  assert.match(smoke, /scan history is not ordered or lacks counts/);
});

test('ICT scheduler and persistence are service-role only and proposal-only', () => {
  const sql = read('supabase/nexus-migrations/20261207_0017_nexus_quant_ict_scanner.sql');
  assert.match(sql, /nexus_enqueue_due_ict_scan_tasks/);
  assert.match(sql, /nexus_store_ict_universe_scan/);
  assert.match(sql, /nexus_get_quant_ict_scanner/);
  assert.match(sql, /permission_profile_id in \('quant-proposal-only-v1','quant-research-readonly-v1'\)/);
  assert.match(sql, /execute_trade'='false'/);
  assert.match(sql, /withdraw'='false'/);
  assert.match(sql, /from public,anon,authenticated/);
  assert.match(sql, /force row level security/i);
});
