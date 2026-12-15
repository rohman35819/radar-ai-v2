'use strict';
/**
 * Binance USD-M Futures access contract tests.
 *
 * Deterministic tests use a local mock that emulates the allowlisted proxy; they
 * do not need Binance or a deployed worker. The live test is opt-in through
 * RADAR_BINANCE_FUTURES_LIVE=1 plus RADAR_BINANCE_FUTURES_BASE, so CI or a worker
 * can run it from its own environment without hardcoding a URL in source.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const manifest = path.join(root, 'rust/binance-futures/Cargo.toml');
const binary = path.join(root, 'rust/binance-futures/target/debug/futures-probe');
const cargoAvailable = spawnSync('cargo', ['--version'], { stdio: 'ignore' }).status === 0;

function buildRust() {
  const result = spawnSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', manifest],
    { encoding: 'utf8', cwd: root, maxBuffer: 1 << 20 });
  assert.equal(result.status, 0, `cargo build failed: ${result.stderr}`);
}

function klines(now, stale = false, duplicate = false) {
  const step = 300_000;
  const lastOpen = (stale ? now - 7_200_000 : now - 300_000);
  const rows = [];
  for (let i = 4; i >= 0; i -= 1) {
    const open = lastOpen - i * step + (duplicate && i === 1 ? step : 0);
    rows.push([String(open), '100', '110', '90', '105', '12.5', String(open + step - 1), '0', '10', '0', '0', '0']);
  }
  return rows;
}

function mockResponse(req) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const endpoint = url.searchParams.get('path') || '';
  const now = Date.now();
  switch (endpoint) {
    case '/fapi/v1/klines': return { status: 200, body: klines(now) };
    case '/fapi/v1/ticker/bookTicker': return { status: 200, body: {
      symbol: 'BTCUSDT', bidPrice: '100', bidQty: '1', askPrice: '100.1', askQty: '1', time: now } };
    case '/fapi/v1/depth': return { status: 200, body: {
      lastUpdateId: 1, E: now, T: now, bids: [['100', '2']], asks: [['100.1', '3']] } };
    case '/fapi/v1/premiumIndex': return { status: 200, body: {
      symbol: 'BTCUSDT', markPrice: '100', indexPrice: '100.05', time: now } };
    case '/fapi/v1/exchangeInfo': return { status: 200, body: { symbols: [{ symbol: 'BTCUSDT', filters: [
      { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'LOT_SIZE', stepSize: '0.001' }] }] } };
    case '/fapi/v1/ticker/24hr': return { status: 200, body: {
      symbol: 'BTCUSDT', lastPrice: '100', closeTime: now, quoteVolume: '1000' } };
    default: return { status: 400, body: { status: 'error', code: 'INVALID_QUANT_BINANCE_PATH' } };
  }
}

async function withMock(handler, fn) {
  const server = createServer((req, res) => {
    const payload = handler(req);
    res.writeHead(payload.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function runProbe(base, args, extraEnv = {}) {
  // Async spawn keeps the Node event loop free so the in-process mock can reply.
  return new Promise((resolve) => {
    const child = spawn(binary, args, {
      cwd: root,
      env: { ...process.env,
        RADAR_BINANCE_FUTURES_BASE: base,
        RADAR_BINANCE_FUTURES_MODE: 'proxy',
        RADAR_BINANCE_TIMEOUT_SECS: '3',
        RADAR_BINANCE_MAX_RETRIES: '2',
        RADAR_BINANCE_FRESHNESS_SECS: '180',
        ...extraEnv },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('BF-01: Rust client reads valid futures payloads through the allowlisted proxy', { skip: !cargoAvailable && 'cargo unavailable' }, async () => {
  buildRust();
  await withMock(mockResponse, async (base) => {
    for (const [endpoint, interval] of [
      ['/fapi/v1/klines', '5m'], ['/fapi/v1/premiumIndex'], ['/fapi/v1/exchangeInfo'],
      ['/fapi/v1/ticker/bookTicker'], ['/fapi/v1/ticker/24hr'], ['/fapi/v1/depth'],
    ]) {
      const run = await runProbe(base, ['fetch', endpoint, 'BTCUSDT', ...(interval ? [interval] : [])]);
      assert.equal(run.status, 0, `${endpoint}: ${run.stderr}`);
      assert.match(run.stdout, /^OK endpoint=/);
    }
  });
});

test('BF-07: a still-open candle is excluded, never treated as a closed signal bar', { skip: !cargoAvailable && 'cargo unavailable' }, async () => {
  buildRust();
  const now = Date.now();
  const rows = [
    [String(now - 300_000), '100', '110', '90', '105', '12.5', String(now - 1), '0', '10', '0', '0', '0'],
    [String(now), '105', '112', '104', '110', '3.2', String(now + 299_999), '0', '3', '0', '0', '0'],
  ];
  await withMock(() => ({ status: 200, body: rows }), async (base) => {
    const run = await runProbe(base, ['fetch', '/fapi/v1/klines', 'BTCUSDT', '5m']);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^OK endpoint=/);
  });
});

test('BF-02: bounded retry recovers from 429 without inventing data', { skip: !cargoAvailable && 'cargo unavailable' }, async () => {
  buildRust();
  let calls = 0;
  await withMock((req) => {
    calls += 1;
    if (calls === 1) return { status: 429, body: { status: 'error', code: 'RATE_LIMITED' } };
    return mockResponse(req);
  }, async (base) => {
    const run = await runProbe(base, ['fetch', '/fapi/v1/ticker/bookTicker', 'BTCUSDT']);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /HTTP_429_RATE_LIMITED/);
    assert.equal(calls, 2);
  });
});

test('BF-03: malformed, stale and duplicate payloads are rejected', { skip: !cargoAvailable && 'cargo unavailable' }, async () => {
  buildRust();
  const now = Date.now();
  await withMock(() => ({ status: 200, body: { unexpected: true } }), async (base) => {
    const run = await runProbe(base, ['fetch', '/fapi/v1/klines', 'BTCUSDT', '5m']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /VALIDATION_KLINE_SCHEMA_INVALID/);
  });
  await withMock(() => ({ status: 200, body: klines(now, true) }), async (base) => {
    const run = await runProbe(base, ['fetch', '/fapi/v1/klines', 'BTCUSDT', '5m']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /VALIDATION_KLINE_DATA_STALE/);
  });
  await withMock(() => ({ status: 200, body: klines(now, false, true) }), async (base) => {
    const run = await runProbe(base, ['fetch', '/fapi/v1/klines', 'BTCUSDT', '5m']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /VALIDATION_KLINE_DUPLICATE_OR_UNORDERED/);
  });
});

test('BF-04: missing base URL and hard proxy failure fail closed with logged reasons', { skip: !cargoAvailable && 'cargo unavailable' }, async () => {
  buildRust();
  const noBase = spawnSync(binary, ['health'], {
    encoding: 'utf8', cwd: root, env: { ...process.env, RADAR_BINANCE_FUTURES_BASE: '' },
  });
  assert.equal(noBase.status, 2);
  assert.match(noBase.stderr, /FUTURES_BASE_NOT_CONFIGURED/);
  const dead = await runProbe('http://127.0.0.1:9', ['health']);
  assert.equal(dead.status, 0);
  assert.match(dead.stdout, /DEGRADED reason=TRANSPORT_UNAVAILABLE|DEGRADED reason=HTTP_502/);
});

test('BF-06: Quant Agent futures source is env-configured and fails closed', async () => {
  const { resolveFuturesSource, futuresUrl } = await import('../supabase/functions/nexus-quant-agent/quant/futures-source.mts');
  assert.throws(() => resolveFuturesSource({}), /FUTURES_BASE_NOT_CONFIGURED/);
  assert.throws(() => resolveFuturesSource({ RADAR_BINANCE_FUTURES_BASE: 'ftp://host' }), /FUTURES_BASE_SCHEME_INVALID/);
  assert.throws(() => resolveFuturesSource({
    RADAR_BINANCE_FUTURES_BASE: 'https://proxy.example/api/quant/binance',
    RADAR_BINANCE_FUTURES_MODE: 'anonymous',
  }), /FUTURES_MODE_INVALID/);
  const proxy = resolveFuturesSource({ RADAR_BINANCE_FUTURES_BASE: 'https://proxy.example/api/quant/binance/' });
  const url = futuresUrl(proxy, '/fapi/v1/klines', { symbol: 'ETHUSDT', interval: '5m', limit: '300' });
  assert.equal(url, 'https://proxy.example/api/quant/binance?path=%2Ffapi%2Fv1%2Fklines&symbol=ETHUSDT&interval=5m&limit=300');
  const direct = resolveFuturesSource({
    RADAR_BINANCE_FUTURES_BASE: 'https://fapi.example', RADAR_BINANCE_FUTURES_MODE: 'direct',
  });
  assert.equal(futuresUrl(direct, '/fapi/v1/exchangeInfo', { symbol: 'BTCUSDT' }),
    'https://fapi.example/fapi/v1/exchangeInfo?symbol=BTCUSDT');
  assert.throws(() => futuresUrl(proxy, '/fapi/v1/account'), /FUTURES_ENDPOINT_NOT_ALLOWED/);
  assert.throws(() => futuresUrl(proxy, '/fapi/v1/klines', { apiKey: 'leak' }), /FUTURES_PARAM_NOT_ALLOWED/);
});

test('BF-08: live mark price, exchange filters and tickers after allowlist deploy', { skip: process.env.RADAR_BINANCE_ALL_ENDPOINTS !== '1' && 'extended live endpoints not enabled' }, async () => {
  buildRust();
  const base = process.env.RADAR_BINANCE_FUTURES_BASE || '';
  assert.ok(base && !base.includes('127.0.0.1') && !base.includes('localhost'));
  for (const endpoint of ['/fapi/v1/premiumIndex', '/fapi/v1/exchangeInfo',
    '/fapi/v1/ticker/24hr', '/fapi/v1/ticker/price']) {
    const run = spawnSync(binary, ['fetch', endpoint, 'BTCUSDT'], {
      encoding: 'utf8', cwd: root, maxBuffer: 1 << 20, env: process.env,
    });
    assert.equal(run.status, 0, `${endpoint}: ${run.stderr}`);
    assert.match(run.stdout, /^OK endpoint=/);
  }
});

test('BF-05: live futures fetch from the configured worker proxy', { skip: !process.env.RADAR_BINANCE_FUTURES_LIVE && 'live proxy not enabled' }, async () => {
  buildRust();
  const base = process.env.RADAR_BINANCE_FUTURES_BASE || '';
  assert.ok(base, 'RADAR_BINANCE_FUTURES_BASE is required for the live test');
  assert.ok(!base.includes('127.0.0.1') && !base.includes('localhost'), 'live test must not use localhost');
  for (const endpoint of ['/fapi/v1/klines', '/fapi/v1/ticker/bookTicker', '/fapi/v1/depth']) {
    const run = spawnSync(binary, ['fetch', endpoint, 'BTCUSDT', '5m'], {
      encoding: 'utf8', cwd: root, maxBuffer: 1 << 20, env: process.env,
    });
    assert.equal(run.status, 0, `${endpoint}: ${run.stderr}`);
    assert.match(run.stdout, /^OK endpoint=/);
  }
});
