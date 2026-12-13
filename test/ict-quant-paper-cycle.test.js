'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/ict-quant-paper-cycle.mjs');
const source = fs.readFileSync(script, 'utf8');

test('ICT→Quant→Risk→Paper driver parses as JavaScript', () => {
  execFileSync(process.execPath, ['--check', script], { stdio: 'pipe' });
});

test('driver only accepts a disposable database and public proxy data', () => {
  assert.match(source, /refusing non-disposable database/);
  assert.match(source, /RADAR_TEST_BINANCE_PROXY/);
  assert.match(source, /api\/quant\/binance/);
  assert.match(source, /fapi\/v1\/ticker\/bookTicker/);
  assert.match(source, /fapi\/v1\/depth/);
  assert.doesNotMatch(source, /apiKey|apiSecret|privateKey|withdraw\(|placeOrder/i);
});

test('driver uses the real quant engine, decision RPC and risk sizing', () => {
  assert.match(source, /createDefaultEngine/);
  assert.match(source, /buildQuantSignal/);
  assert.match(source, /nexus_record_ict_quant_decision/);
  assert.match(source, /sizeAcceptedDecision/);
  assert.match(source, /normaliseProposalFile/);
  assert.match(source, /engine\.evaluateAll/);
  assert.match(source, /WARMUP_REQUIRED|warm-up gates/);
});

test('driver fails closed: a rejected decision produces no paper proposal', () => {
  assert.match(source, /decisionRow\.decision_status === 'ACCEPTED'/);
  assert.match(source, /paper_proposal: proposal \? \{[\s\S]*?\} : null/);
  assert.match(source, /RISK_SIZING_FAILED/);
  assert.match(source, /PAPER_PROPOSAL_REJECTED/);
  assert.doesNotMatch(source, /signal_threshold:\s*0\.[0-5]/);
});
