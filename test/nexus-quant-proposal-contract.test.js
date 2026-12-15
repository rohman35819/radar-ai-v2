'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('Quant agent emits tick-size rounded proposal-only SL/TP from the fail-closed signal builder', () => {
  const agent = read('supabase/functions/nexus-quant-agent/index.ts');
  const signal = read('supabase/functions/nexus-quant-agent/signal.js');
  assert.match(agent, /import \{ buildQuantSignal \} from "\.\/signal\.js"/);
  assert.match(agent, /\/fapi\/v1\/exchangeInfo/);
  assert.match(agent, /const signal = buildQuantSignal\(\{[^\n]*tickSize/);
  assert.match(agent, /tick_size: tickSize/);
  assert.match(agent, /^\s+signal,$/m);
  assert.match(agent, /^\s+proposal: signal\.trade_plan,$/m);
  assert.match(signal, /roundToTick/);
  assert.match(signal, /TICK_SIZE_ROUNDING_COLLAPSE/);
  assert.match(signal, /CLOSED_CANDLE_BEYOND_STOP/);
  assert.match(signal, /risk_reward: \{ tp1: 1, tp2: 2, tp3: 3 \}/);
  assert.match(signal, /orders_created: false/);
  assert.doesNotMatch(signal, /placeOrder|createOrder|withdraw\s*\(/i);
});


test('ICT SIGNAL_READY tasks are scheduled, evaluated by Quant, kept proposal-only and durably recorded under the worker lease', () => {
  const runtime = read('supabase/functions/nexus-agent-runtime/index.ts');
  const scheduler = read('supabase/functions/nexus-scheduled-worker/index.ts');
  const migration = read('supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql');
  assert.match(scheduler, /nexus_enqueue_due_ict_quant_tasks/);
  assert.match(runtime, /nexus_record_ict_quant_decision/);
  assert.match(runtime, /p_ict_result_id: ictResultId/);
  assert.match(runtime, /p_fencing_token: task\.fencing_token/);
  assert.match(runtime, /p_quant_result: result/);
  assert.match(runtime, /paperEnqueueDecisionId\\s*=\\s*ictDecision\\?\\.decision_status\\s*===\\s*"ACCEPTED"/);
  assert.doesNotMatch(runtime, /paperEnqueueDecisionId = ictResultId === null/);
  assert.match(runtime, /nexus_enqueue_paper_proposal/);
  assert.match(runtime, /p_decision_id: paperEnqueueDecisionId/);
  assert.match(runtime, /quant_ict_decision_persist_failed/);
  assert.match(migration, /create table nexus\.quant_ict_quant_decisions/);
  assert.match(migration, /unique \(ict_result_id,engine_version\)/);
  assert.match(migration, /decision_status in \('ACCEPTED','REJECTED'\)/);
  assert.match(migration, /nexus_enqueue_due_ict_quant_tasks/);
  assert.match(migration, /nexus_record_ict_quant_decision/);
  assert.match(migration, /force row level security/);
  assert.match(migration, /grant execute .* to service_role/s);
  assert.doesNotMatch(migration, /placeOrder|createOrder|withdraw\s*\(/i);
});


test('ICT proposal idempotency spans separate scan result IDs for one closed candle', () => {
  const migration = read('supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql');
  const smoke = read('supabase/nexus-migrations/tests/20261209_0021_nexus_ict_quant_proposal_ledger_smoke.sql');
  assert.match(migration, /quant_ict_quant_decisions_candle_uidx/);
  assert.ok(migration.includes("select distinct on (r.symbol,r.timeframe)"));
  assert.ok(migration.includes("v_now-latest.closed_candle_at <="));
  assert.match(migration, /ICT_CANDLE_STALE_OR_NOT_CLOSED/);
  assert.match(migration, /ICT_QUANT_DIRECTION_MISMATCH/);
  assert.match(migration, /TRADE_PLAN_GEOMETRY_INVALID/);
  assert.ok(migration.includes("v_signal.symbol||':'||v_signal.timeframe"));
  assert.ok(migration.includes("v_ict.symbol||':'||v_ict.timeframe"));
  assert.match(migration, /on conflict do nothing returning id into v_id/);
  assert.match(smoke, /same closed candle created duplicate Quant tasks/);
  assert.match(smoke, /stale ICT signal was enqueued/);
});
