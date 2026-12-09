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
  assert.match(agent, /\/exchangeInfo\?symbol=/);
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
