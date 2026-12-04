'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync(require.resolve('../public/trading.html'), 'utf8');
const css = fs.readFileSync(require.resolve('../public/trading.css'), 'utf8');
const js = fs.readFileSync(require.resolve('../public/trading.js'), 'utf8');
const nexus = fs.readFileSync(require.resolve('../public/quant-nexus.js'), 'utf8');
const exchangeService = fs.readFileSync(require.resolve('../lib/exchanges.js'), 'utf8');

test('Exchange Hub hanya menampilkan Binance dan memuat akun otomatis tanpa token atau tombol Connect', () => {
  assert.match(html, /data-exchange-tab="Binance"/);
  assert.match(html, /\/trading\.js\?v=v2\.4\.3/);
  assert.doesNotMatch(html, /Bybit|bybit|exchange-access-token|connect-exchange|refresh-account|refresh-exchange-status/);
  assert.doesNotMatch(html, /menunggu autentikasi|terkunci/i);
  assert.doesNotMatch(js, /localStorage|sessionStorage|x-exchange-access-token|EXCHANGE_ACCESS_TOKEN/);
  assert.doesNotMatch(js, /Bybit|bybit|BYBIT/);
  assert.match(js, /fetch\('\/api\/exchanges\/binance\/account'/);
  assert.match(js, /loadExchangeStatus\(\)\.then\(\(\)\s*=>\s*connectExchange\(\)\)/);
});

test('Exchange Hub menampilkan identitas akun terverifikasi dan fingerprint tanpa menyimpan token browser', () => {
  assert.match(html, /id="account-identity"/);
  assert.match(js, /identity\.display_name/);
  assert.match(js, /identity\.key_fingerprint/);
  assert.match(js, /API akun berhasil merespons/);
});

test('Exchange Hub menghapus saldo dan posisi lama ketika refresh akun gagal', () => {
  assert.match(js, /clearAccount\(\);\s*const empty\s*=\s*document\.createElement\('div'\);\s*empty\.className\s*=\s*'account-empty account-error'/);
  assert.match(js, /classList\.remove\('account-warning'\)/);
});

test('Exchange Hub membatasi waktu request akun dan ticker serta menjaga request antar-exchange', () => {
  assert.match(js, /AbortSignal\.timeout\(20000\)/);
  assert.match(js, /AbortSignal\.timeout\(15000\)/);
  assert.match(js, /requestId\s*===\s*accountRequestId/);
  assert.match(js, /(\+\+accountRequestId|accountRequestId\+\+)/);
});

test('Exchange Hub memvalidasi pair sebelum mengambil ticker', () => {
  assert.match(js, /if\s*\(\s*!\s*\/\^\[A-Z0-9\]\{3,24\}\$\/\.test\(symbol\)\)/);
});

test('Exchange Hub memiliki layout responsif dan fokus keyboard yang terlihat', () => {
  assert.match(css, /@media\(max-width:520px\)/);
  assert.match(css, /button:focus-visible,input:focus-visible/);
  assert.match(html, /aria-pressed="true"/);
});
test('Exchange Hub memakai status izin API Key khusus Binance, bukan canTrade akun', () => {
  assert.match(exchangeService, /\/sapi\/v1\/account\/apiRestrictions/);
  assert.match(exchangeService, /enableSpotAndMarginTrading/);
  assert.match(exchangeService, /enableFutures/);
  assert.match(js, /account\.api_permissions/);
  assert.ok(js.includes('withdrawals'));
  assert.ok(js.includes('transfers'));
  assert.match(js, /const unknown\s*=\s*!available/);
  assert.doesNotMatch(js, /Boolean\(account\.spot\?\.can_trade\)/);
  assert.doesNotMatch(js, /Boolean\(account\.futures\?\.can_trade\)/);
  assert.match(exchangeService, /method: 'GET'/);
  assert.doesNotMatch(exchangeService, /method: '(POST|PUT|PATCH|DELETE)'/);
  assert.doesNotMatch(js, /\/api\/v[13]\/order|\/fapi\/v1\/order|\/fapi\/v2\/order/);
});



test('Exchange Hub never labels an unverified API key as read-only', () => {
  assert.ok(js.includes('TERHUBUNG / IZIN BELUM TERVERIFIKASI'));
  assert.ok(!js.includes('READ-ONLY / IZIN BELUM TERVERIFIKASI'));
  assert.ok(js.includes('PERINGATAN / PERMISSION API AKTIF'));
});

test('Exchange Hub menampilkan saldo utama di atas dengan pembaruan real time dan navigasi balik yang jelas', () => {
  assert.match(html, /id="balance-hero"/);
  assert.match(html, /id="primary-balance"/);
  assert.match(html, /id="refresh-live"/);
  assert.match(html, /aria-label="Kembali ke dashboard RADAR AI"/);
  assert.match(css, /\.balance-hero/);
  assert.match(js, /setInterval\(/);
  assert.match(js, /60000/);
  assert.match(js, /30000/);
  assert.match(js, /renderPrimaryBalance/);
});

test('NEXUS Quant dispatch and Exchange preflight remain wired to authenticated Task Queue actions', () => {
  assert.match(nexus, /action:'quant_analyze'/);
  assert.match(nexus, /action:'quant_task_status'/);
  assert.match(nexus, /action:'exchange_preflight'/);
  assert.match(nexus, /action:'exchange_preflight_status'/);
  assert.match(nexus, /preflightButton\.addEventListener\('click',runPreflight\)/);
});
