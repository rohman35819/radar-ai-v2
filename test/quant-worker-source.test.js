'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('WORKER-01: no hardcoded Binance futures host in Edge Quant/Worker functions', () => {
  for (const dir of ['supabase/functions/nexus-agent-runtime', 'supabase/functions/nexus-quant-agent']) {
    const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    for (const file of walk(dir)) {
      assert.doesNotMatch(read(file), /fapi\.binance\.com/, `hardcoded exchange host in ${file}`);
    }
  }
});

test('WORKER-02: quant.universe_scan uses env-configured allowlisted futures source', () => {
  const worker = read('supabase/functions/nexus-agent-runtime/index.ts');
  const start = worker.indexOf('task.task_type === "quant.universe_scan"');
  const end = worker.indexOf('p_exchange_metadata:', start);
  assert.ok(start > 0 && end > start, 'universe_scan branch not found');
  const branch = worker.slice(start, end);
  assert.match(branch, /resolveFuturesSource\(\{/);
  assert.match(branch, /RADAR_BINANCE_FUTURES_BASE/);
  assert.match(branch, /futuresUrl\(scanSource, "\/fapi\/v1\/exchangeInfo"/);
  assert.match(branch, /futuresUrl\(scanSource, "\/fapi\/v1\/ticker\/24hr"/);
  assert.match(branch, /futuresUrl\(scanSource, "\/fapi\/v1\/klines"/);
});

test('WORKER-03: W1 timeframe aligned across ICT scanner, worker and Quant agent', () => {
  const ict = read('supabase/functions/nexus-quant-agent/ict.js');
  assert.match(ict, /W1:\s*\{\s*interval:\s*"1w"/);
  const worker = read('supabase/functions/nexus-agent-runtime/index.ts');
  assert.match(worker, /\["M5", "M15", "M30", "H1", "H4", "D1", "W1"\]/);
  const agent = read('supabase/functions/nexus-quant-agent/index.ts');
  assert.match(agent, /new Set\(\["M5", "M15", "M30", "H1", "H4", "D1", "W1"\]\)/);
});

test('WORKER-05: bounded rotating multi-symbol universe without parameterless ticker request', () => {
  const worker = read('supabase/functions/nexus-agent-runtime/index.ts');
  const start = worker.indexOf('task.task_type === "quant.universe_scan"');
  const end = worker.indexOf('p_exchange_metadata:', start);
  const branch = worker.slice(start, end);
  assert.match(branch, /const UNIVERSE_SLICE = 25;/);
  assert.match(branch, /const start = offset % eligible\.length;/);
  assert.match(branch, /mapBounded\(slice, 5/);
  assert.match(branch, /futuresUrl\(scanSource, "\/fapi\/v1\/ticker\/24hr", \{ symbol: sym \}\)/);
  assert.match(branch, /minQuoteVolumeUsd: 5000000/);
  assert.match(branch, /maxSymbols: 5, offset: 0/);
  assert.doesNotMatch(branch, /ticker\/24hr"\s*\)\s*,\s*\{/);
});

test('WORKER-04: futuresUrl enforces endpoint and parameter allowlist', async () => {
  const { resolveFuturesSource, futuresUrl } = await import(
    '../supabase/functions/nexus-quant-agent/quant/futures-source.mts'
  );
  const source = resolveFuturesSource({
    RADAR_BINANCE_FUTURES_BASE: 'https://radar-ai-v2.hostless.app/api/quant/binance',
    RADAR_BINANCE_FUTURES_MODE: 'proxy',
  });
  const url = futuresUrl(source, '/fapi/v1/klines', { symbol: 'BTCUSDT', interval: '1h', limit: '120' });
  assert.equal(url, 'https://radar-ai-v2.hostless.app/api/quant/binance?path=%2Ffapi%2Fv1%2Fklines&symbol=BTCUSDT&interval=1h&limit=120');
  assert.throws(() => futuresUrl(source, '/fapi/v1/account', {}), /FUTURES_ENDPOINT_NOT_ALLOWED/);
  assert.throws(() => futuresUrl(source, '/fapi/v1/klines', { apiKey: 'leak' }), /FUTURES_PARAM_NOT_ALLOWED/);
  assert.throws(() => resolveFuturesSource({}), /FUTURES_BASE_NOT_CONFIGURED/);
});
