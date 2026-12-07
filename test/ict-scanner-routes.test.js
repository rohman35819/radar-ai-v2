'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ingest = require('../lib/ingest');
const { createApp } = require('../server');

async function withApp(ictScannerService, run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-ict-routes-'));
  const cfg = { ...ingest.loadConfig(), dataDir, feeds: [], tgToken: '', tgChat: '', exchEnabled: false, refreshMs: 3600000 };
  const app = createApp({ cfg, state: ingest.emptyState(), ictScannerService });
  await new Promise((resolve) => app.server.listen(0, resolve));
  try { await run('http://127.0.0.1:' + app.server.address().port); }
  finally { app.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); }
}

test('ICT scanner API passes bounded timeframe and universe options to its service', async () => {
  let received;
  await withApp({ scan: async (options) => { received = options; return { status: 'success', universe: { scanned: 20 }, timeframes: { '5m': { signals: [] } } }; } }, async (base) => {
    const response = await fetch(base + '/api/ict-scanner?limit=40&timeframes=5m,1h,1d');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).universe.scanned, 20);
  });
  assert.deepEqual(received, { limit: 40, timeframes: ['5m', '1h', '1d'] });
});

test('ICT scanner API rejects unsupported limits and timeframes before calling the service', async () => {
  let calls = 0;
  await withApp({ scan: async () => { calls += 1; return { status: 'success' }; } }, async (base) => {
    const limit = await fetch(base + '/api/ict-scanner?limit=1000');
    assert.equal(limit.status, 400);
    assert.equal((await limit.json()).code, 'INVALID_ICT_SCANNER_LIMIT');
    const timeframe = await fetch(base + '/api/ict-scanner?timeframes=2m');
    assert.equal(timeframe.status, 400);
    assert.equal((await timeframe.json()).code, 'INVALID_ICT_TIMEFRAME');
  });
  assert.equal(calls, 0);
});
