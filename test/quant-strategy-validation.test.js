'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

test('STRAT-01: research evidence keeps unchanged gates and fabricates no signal', () => {
  const d = JSON.parse(fs.readFileSync(path.join(root, 'docs/quant/quant-strategy-validation-evidence.json'), 'utf8'));
  assert.equal(d.methodology.threshold, 0.65);
  assert.equal(d.methodology.min_risk, 0.6);
  assert.deepEqual(Object.keys(d.comparison).sort(),
    ['category_balanced', 'category_majority', 'current', 'median']);
  for (const result of Object.values(d.comparison)) {
    assert.equal(result.signals, 0);
    assert.equal(result.metrics.samples, 0);
  }
  assert.ok(d.dataset.checksums && Object.keys(d.dataset.checksums).length >= 3);
  assert.match(d.source, /official Binance USD-M/);
});

test('STRAT-02: strategy script has no production or execution path', () => {
  const src = fs.readFileSync(path.join(root, 'scripts/quant-strategy-validation.mjs'), 'utf8');
  assert.match(src, /RADAR_STRATEGY_DATA_DIR/);
  assert.match(src, /CHECKSUM_MISMATCH/);
  assert.doesNotMatch(src, /placeOrder\s*\(|createOrder\s*\(|withdraw\s*\(|apiKey\s*[:=]|privateKey\s*[:=]/);
});
