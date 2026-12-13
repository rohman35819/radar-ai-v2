'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/quant-universe-cycle-evidence.mjs');
const source = fs.readFileSync(script, 'utf8');

test('cycle evidence script parses as JavaScript', () => {
  execFileSync(process.execPath, ['--check', script], { stdio: 'pipe' });
});

test('optional proxy mode uses only the allowlisted public klines path and labels its mixed source', () => {
  assert.match(source, /RADAR_TEST_BINANCE_PROXY/);
  assert.match(source, /path=\$\{encodeURIComponent\('\/fapi\/v1\/klines'\)\}/);
  assert.match(source, /data-api\.binance\.vision\/api\/v3\/ticker\/24hr/);
  assert.match(source, /public_quant_proxy_klines_spot_volume/);
  assert.match(source, /proxy_allowlist_ranked_by_spot_24h_quote_volume/);
  assert.match(source, /PROXY_FUTURES_KLINES \+ PUBLIC_SPOT_24H_QUOTE_VOLUME/);
  assert.match(source, /bySymbol\.get\(symbol\) >= 5_000_000/,
    'proxy universe must still satisfy the 5m quote-volume floor');
  assert.match(source, /candidates\.length !== 5/, 'both modes must still require five candidates');
  assert.doesNotMatch(source, /apiKey|apiSecret|privateKey|withdraw|placeOrder/i);
});

test('cycle evidence script only uses public Binance data and a disposable database', () => {
  assert.match(source, /RADAR_TEST_PG_URL is required/);
  assert.match(source, /refusing non-disposable database/);
  assert.match(source, /selectUsdmPerpetualUniverse/);
  assert.match(source, /minQuoteVolumeUsd: 5_000_000/);
  assert.match(source, /quant\.universe_scan/);
  assert.match(source, /https:\/\/fapi\.binance\.com\/fapi\/v1\/exchangeInfo/);
  assert.match(source, /https:\/\/fapi\.binance\.com\/fapi\/v1\/ticker\/24hr/);
  assert.match(source, /closedBarOpen/);
  assert.match(source, /nexus_store_ict_universe_scan/);
  assert.match(source, /nexus_get_quant_ict_scanner/);
  assert.doesNotMatch(source, /apiKey|apiSecret|privateKey|withdraw|placeOrder/i);
});
