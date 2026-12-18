'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

test('GATE-EVID-01: real-data evidence covers every gate and fabricates no signal', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(root, 'docs/quant/quant-gate-evidence-20261218.json'), 'utf8'));
  assert.equal(doc.thresholds.composite, 0.65);
  assert.equal(doc.thresholds.risk, 0.6);
  assert.ok(doc.combinations >= 20);
  assert.equal(doc.qualifying_signals, 0);
  assert.equal(doc.depth_probe.limit_50, 'HTTP_200');
  assert.equal(doc.depth_probe.limit_100, 'HTTP_400');
  assert.equal(doc.failed_gate_counts.DIRECTION_NOT_CONFIRMED, doc.combinations);
  assert.equal(doc.failed_gate_counts.RISK_FILTER_REJECTED, doc.combinations);
  assert.ok(!doc.failed_gate_counts.DATA_FRESH);
  assert.ok(!doc.failed_gate_counts.FORMULA_COVERAGE);
  assert.ok(!doc.failed_gate_counts.FORMULA_HISTORY);
  assert.ok(!doc.failed_gate_counts.LIQUIDITY);
  assert.ok(!doc.failed_gate_counts.TICK_SIZE);
});

test('GATE-EVID-02: evidence script uses env base and real public endpoints', () => {
  const src = fs.readFileSync(path.join(root, 'scripts/quant-gate-evidence.mjs'), 'utf8');
  assert.match(src, /RADAR_BINANCE_PROXY_BASE/);
  assert.match(src, /\/fapi\/v1\/klines/);
  assert.match(src, /\/fapi\/v1\/ticker\/bookTicker/);
  assert.match(src, /\/fapi\/v1\/depth/);
  assert.match(src, /\/fapi\/v1\/exchangeInfo/);
  assert.doesNotMatch(src, /placeOrder\s*\(|createOrder\s*\(|withdraw\s*\(|apiKey\s*[:=]|privateKey\s*[:=]/);
});
