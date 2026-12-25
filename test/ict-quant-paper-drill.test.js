'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/ict-quant-paper-drill.mjs');
const source = fs.readFileSync(script, 'utf8');

test('DRILL-01: chain drill parses as JavaScript and enforces a disposable database', () => {
  execFileSync(process.execPath, ['--check', script], { stdio: 'pipe' });
  assert.match(source, /refusing non-disposable database/);
  assert.match(source, /RADAR_TEST_PG_URL/);
});

test('DRILL-02: public W1 ICT is real and the Quant plan is explicitly labelled a drill fixture', () => {
  assert.match(source, /detectIctSetup\(\{ candles, timeframe: 'W1', now \}\)/);
  assert.match(source, /data-api\.binance\.vision/);
  assert.match(source, /TECHNICAL_DRILL_FIXTURE/);
  assert.match(source, /real_signal: false/);
  assert.match(source, /NOT a real Quant signal/);
  assert.doesNotMatch(source, /signal_threshold:\s*0\.[0-5]/);
});

test('DRILL-03: full chain uses real SQL RPCs, risk sizing, paper adapter and staged exits', () => {
  for (const snippet of ['nexus_enqueue_due_ict_quant_tasks', 'nexus_record_ict_quant_decision',
    'sizeAcceptedDecision', 'normaliseProposalFile', 'scripts/paper-mvp.mjs',
    'reconciliation_balanced', 'TP1', 'TP2', 'TP3']) {
    assert.ok(source.includes(snippet), `missing chain step: ${snippet}`);
  }
});

test('DRILL-04: no credentials, private account, live order or withdrawal path', () => {
  assert.doesNotMatch(source, /apiKey|apiSecret|privateKey|placeOrder|withdraw\s*\(/i);
  assert.match(source, /exchange_orders_submitted !== 0/);
  assert.match(source, /testnet_orders_submitted !== 0/);
  assert.match(source, /DUPLICATE_PARTIAL_EXIT/);
});
