'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const MIG = 'supabase/nexus-migrations/20261218_0024_paper_trading_learning.sql';
const SMOKE = 'supabase/nexus-migrations/tests/20261218_0024_paper_trading_learning_smoke.sql';
const CHAT = 'supabase/functions/nexus-chat/index.ts';
const CI = '.github/workflows/test.yml';

test('PL-01: additive migration stores all paper data classes under forced RLS', () => {
  const s = read(MIG);
  for (const table of ['paper_learning_signals', 'paper_learning_positions', 'paper_learning_events',
    'paper_learning_evaluations', 'paper_learning_recommendations']) {
    assert.match(s, new RegExp(`create table if not exists nexus\\.${table}`));
    assert.match(s, /alter table nexus\.%I force row level security/);
  }
  for (const col of ['market_context', 'formula_ids', 'strategy_version', 'engine_version',
    'initial_margin_usd', 'maintenance_margin_usd', 'liquidation_price', 'tp1_price', 'tp2_price',
    'tp3_price', 'fee_usd', 'slippage_usd', 'funding_usd']) {
    assert.ok(s.includes(col), `missing ${col}`);
  }
  for (const rpc of ['nexus_record_paper_signal', 'nexus_record_paper_position', 'nexus_record_paper_event',
    'nexus_record_paper_evaluation', 'nexus_propose_paper_recommendation', 'nexus_close_paper_position']) {
    assert.match(s, new RegExp(`function nexus\\.${rpc}\\(`));
  }
  assert.match(s, /on conflict \(provenance_ref\) do nothing/);
  assert.match(s, /reject_paper_learning_mutation/);
  assert.doesNotMatch(s, /placeOrder|createOrder|withdraw|apiKey|privateKey|execute_trade|paper_trade/);
});

test('PL-02: NEXUS read RPC is owner-scoped, read-only and metric-complete', () => {
  const s = read(MIG);
  assert.match(s, /create or replace function public\.nexus_paper_learning_report\(/);
  assert.match(s, /p_owner_subject text/);
  assert.match(s, /grant execute on function public\.nexus_paper_learning_report\(text,text,text,integer\) to authenticated,service_role/);
  assert.doesNotMatch(s, /grant execute on function public\.nexus_paper_learning_report\([^)]*\) to anon/);
  for (const m of ['win_rate', 'expectancy_usd', 'profit_factor', 'sample_count',
    'by_symbol', 'by_timeframe', 'by_side', 'by_strategy', 'by_leverage', 'max_drawdown']) {
    assert.ok(s.includes(m), `missing metric ${m}`);
  }
  assert.match(s, /owner_subject = p_owner_subject/);
  assert.match(s, /where owner_subject=p_owner_subject/);
  assert.match(s, /max\(a\.peak - a\.running\)/);
  assert.match(s, /status text not null default 'PROPOSED' check \(status = 'PROPOSED'\)/);
});

test('PL-03: smoke proves idempotency, restart safety and privilege boundaries', () => {
  const s = read(SMOKE);
  assert.match(s, /has_function_privilege/);
  assert.match(s, /'existing'/);
  assert.match(s, /rollback;/);
  assert.match(s, /nexus_close_paper_position/);
  assert.match(s, /by_symbol.*BTCUSDT/);
  assert.match(s, /by_leverage/);
  assert.match(s, /sample_count/);
  assert.match(s, /owner-other/);
  assert.match(s, /max_drawdown_usd/);
});

test('PL-04: NEXUS chat exposes paper_learning_report as simulation read-only', () => {
  const s = read(CHAT);
  assert.match(s, /action==="paper_learning_report"/);
  assert.match(s, /db\.rpc\("nexus_paper_learning_report"/);
  assert.match(s, /p_owner_subject:owner/);
  assert.match(s, /SIMULATION_READ_ONLY/);
  assert.match(s, /"42501"\?403:503/);
});

test('PL-05: CI applies and verifies the new migration on exact head', () => {
  const s = read(CI);
  assert.match(s, /20261218_0024_paper_trading_learning\.sql/);
  assert.match(s, /20261218_0024_paper_trading_learning_smoke\.sql/);
});
