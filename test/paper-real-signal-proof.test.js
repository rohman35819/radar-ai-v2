'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('PAPER-REAL-01: real-signal proof fails closed without a genuine signal', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/paper-trading-real-signal-proof.mjs'), 'utf8');
  assert.match(source, /NO_REAL_SIGNAL_FIXTURE/);
  assert.match(source, /REAL_SIGNATURE_REPLAY_MISMATCH/);
  assert.match(source, /REAL_SIGNAL_NOT_QUALIFIED/);
  assert.match(source, /REAL_SIGNAL_REPLAY_DUPLICATED_FILL/);
  assert.doesNotMatch(source, /placeOrder\s*\(|createOrder\s*\(|withdraw\s*\(|apiKey\s*[:=]|privateKey\s*[:=]/);
});

test('PAPER-REAL-02: unchanged Quant gates and safety flags are referenced', () => {
  const config = fs.readFileSync(path.join(root, 'src/paper/mvp-config.mts'), 'utf8');
  assert.match(config, /signal_threshold: 0\.65/);
  assert.match(config, /paper_only: true/);
  assert.match(config, /live_trading: false/);
  assert.match(config, /execute_trade: false/);
  assert.match(config, /withdraw: false/);
  assert.match(config, /autonomy_stage: 1/);
  assert.match(config, /daily_budget_usd: 0/);
});
