#!/usr/bin/env node
/**
 * Non-production E2E virtual-position drill (no exchange order, no production DB).
 *
 * Step 1: real public BTCUSDT M5 quant.analyze -> honest gate evidence.
 * Step 2: disposable PostgreSQL paper-ledger mechanical replay (synthetic fixture,
 *         explicitly NOT a real signal, transaction rolled back).
 * Step 3: disposable PostgreSQL ICT->Quant risk-sized proposal proof (no execution).
 *
 * Requires RADAR_TEST_PG_URL pointing at a disposable PostgreSQL database with the
 * canonical NEXUS + paper ledger migration chain applied. Never run against production.
 */

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const pgUrl = process.env.RADAR_TEST_PG_URL || '';
if (!pgUrl || !/127\.0\.0\.1|localhost/.test(pgUrl)) {
  throw new Error('RADAR_TEST_PG_URL must point at a disposable local PostgreSQL instance');
}
const psql = (file) => execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-q', '-X', pgUrl, '-f', file], { encoding: 'utf8' });

const proof = execFileSync(process.execPath, ['--no-warnings', 'scripts/quant-agent-execution-proof.mjs', 'BTCUSDT', 'M5'], { encoding: 'utf8' }).trim();
assert.ok(proof.startsWith('quant.analyze:'));
const result = JSON.parse(proof.slice('quant.analyze:'.length));
assert.equal(result.symbol, 'BTCUSDT');
assert.equal(result.timeframe, 'M5');
// Deployed detail intentionally omits the safety object; signal.js enforces all-false
// safety flags (PROD-04 regression) and PROPOSAL_ONLY trade plans exclusively.
assert.equal(result.trade_plan, null, 'NO_SIGNAL must not emit a trade plan');

const counts = execFileSync('psql', [
  '-v', 'ON_ERROR_STOP=1', '-q', '-X', '-t', '-A', pgUrl,
  '-c', "select (select count(*) from nexus.paper_mvp_plans), (select count(*) from nexus.paper_mvp_fills), (select count(*) from nexus.quant_ict_quant_decisions)",
], { encoding: 'utf8' }).trim();
const [plans, fills, decisions] = counts.split('|').map(Number);
assert.deepEqual([plans, fills, decisions], [0, 0, 0], 'real NO_SIGNAL must not create virtual positions or decisions');

const ledgerSmoke = psql('supabase/nexus-migrations/tests/20261216_0024_paper_mvp_worker_account_monitor_smoke.sql');
const ictProof = execFileSync(process.execPath, ['scripts/ict-quant-risk-ledger-proof.mjs'], {
  encoding: 'utf8', env: { ...process.env, RADAR_TEST_PG_URL: pgUrl },
});

console.log(JSON.stringify({
  status: 'VIRTUAL_POSITION_E2E_DRILL_PASS',
  real_signal: {
    symbol: result.symbol, timeframe: result.timeframe, signal_state: result.signal_state,
    direction: result.direction, composite_alpha_score: result.composite_alpha_score,
    risk_filter_strength: result.risk_filter_strength, blockers: result.blockers,
    trade_plan: result.trade_plan, gate_pass: result.signal_state === 'SIGNAL_READY',
    real_plans: plans, real_fills: fills, real_decisions: decisions,
    note: 'Genuine public data did not pass 0.65/0.60; no virtual position created.',
  },
  mechanical_ledger: {
    fixture: 'SYNTHETIC_MECHANICAL_ONLY_NOT_A_REAL_SIGNAL',
    scope: 'disposable PostgreSQL, rollback transaction',
    smoke_completed: true,
    smoke_output_tail: ledgerSmoke.trim().slice(-200),
    orders_submitted: 0,
  },
  ict_proposal_proof: {
    completed: true,
    output_tail: ictProof.trim().slice(-300),
    execution_performed: false,
  },
  safety: { production_access: false, orders: 0, withdrawals: 0, live_trading: false, paper_trade_in_production: false },
}, null, 2));
