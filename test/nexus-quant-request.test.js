'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let extractQuantRequest;
test.before(async () => { ({ extractQuantRequest } = await import('../supabase/functions/nexus-chat/quant-request.mjs')); });

test('parses ACTUSDT and the Indonesian phrase time prime 15', () => {
  assert.deepEqual(extractQuantRequest('koin actusdt long apa short untuk time prime 15'), {
    shouldDispatch: true, symbol: 'ACTUSDT', timeframe: 'M15', reason: 'explicit_market_analysis'
  });
});
test('does not dispatch a market task for general automation discussion', () => {
  const result = extractQuantRequest('kenapa harus membuat tugas dulu, saya mau trading manual sambil menunggu otomatisasi trading');
  assert.equal(result.shouldDispatch, false);
});
test('a short confirmation reuses the exact prior assistant Quant offer', () => {
  const prior = [{ role: 'assistant', content: 'Apakah saya dapat memulai tugas quant.analyze untuk ACT/USDT 15 menit?' }];
  assert.deepEqual(extractQuantRequest('coba, saya mau liat', prior), {
    shouldDispatch: true, symbol: 'ACTUSDT', timeframe: 'M15', reason: 'confirmed_prior_quant_offer'
  });
});
test('does not infer a coin from an unrelated previous conversation', () => {
  assert.equal(extractQuantRequest('coba', [{ role: 'assistant', content: 'Saya siap membantu RADAR AI.' }]).shouldDispatch, false);
});
test('accepts common explicit timeframe forms', () => {
  assert.equal(extractQuantRequest('ACTUSDT short M15').timeframe, 'M15');
  assert.equal(extractQuantRequest('ACT/USDT long 15 menit').timeframe, 'M15');
  assert.equal(extractQuantRequest('ACT-USDT sinyal 5m').timeframe, 'M5');
});

test('Quant UI can surface a queued result while the chat tab remains open', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ui = fs.readFileSync(path.join(__dirname, '../public/nexus.js'), 'utf8');
  assert.match(ui, /monitorQuantTask/);
  assert.match(ui, /action:'quant_task_status'/);
  assert.match(ui, /Pemantauan hanya berjalan saat halaman NEXUS terbuka/);
});
test('Quant agent loads the requested symbol candles instead of substituting BTC or ETH', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const agent = fs.readFileSync(path.join(__dirname, '../supabase/functions/nexus-quant-agent/index.ts'), 'utf8');
  const runtime = fs.readFileSync(path.join(__dirname, '../supabase/functions/nexus-agent-runtime/index.ts'), 'utf8');
  assert.match(agent, /SYMBOL_PATTERN/);
  assert.match(agent, /targetRequest/);
  assert.match(agent, /parseCandles\(targetRaw/);
  assert.match(runtime, /quant_symbol_missing_or_invalid/);
  assert.match(runtime, /quant_timeframe_missing_or_invalid/);
});
