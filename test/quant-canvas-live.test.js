'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync(require.resolve('../public/quant.html'), 'utf8');
const css = fs.readFileSync(require.resolve('../public/quant.css'), 'utf8');
const bundle = fs.readFileSync(require.resolve('../public/quant-live.js'), 'utf8');
const server = fs.readFileSync(require.resolve('../server.js'), 'utf8');

test('Quant Canvas is added to the existing workspace without changing its controls', () => {
  const canvasAt = html.indexOf('id="market-pulse"');
  const statsAt = html.indexOf('class="quant-stats"');
  assert.ok(canvasAt > 0 && statsAt > canvasAt, 'canvas harus tampil sebelum kartu status');
  assert.match(html, /id="quant-live-host"/);
  assert.match(html, /href="#market-pulse"/);
  assert.match(html, /<script src="\/quant\.js\?v=1"><\/script>/);
  assert.match(html, /<script type="module" src="\/quant-live\.js\?v=3"><\/script>/);
  assert.match(html, /quant\.css\?v=3/);
  assert.match(html, /<link rel="stylesheet" href="\/quant-canvas\.css\?v=1">/);
  assert.match(css, /\.quant-canvas-section/);
  assert.match(fs.readFileSync(require.resolve('../public/quant-canvas.css'), 'utf8'), /\.nq-overlay-tf/);
  for (const id of ['research', 'strategies', 'validation', 'paper', 'risk', 'activity']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
});

test('Canvas bundle is self-contained, paper-only and has no secrets', () => {
  assert.ok(bundle.length > 1000);
  assert.doesNotMatch(bundle, /^\s*import\s/m);
  assert.doesNotMatch(bundle, /require\(/);
  assert.doesNotMatch(bundle, /createElement\("style"\)|\.style\.setProperty|\.style\.(width|color)\s*=/);
  assert.doesNotMatch(bundle, /api[_-]?key|password|private[_-]?key/i);
  assert.match(bundle, /nq-overlay-tf/);
  assert.match(bundle, /FORMULA AKTIF/);
  assert.match(bundle, /TIDAK ADA SINYAL BARU DIBUKA/);
  assert.match(bundle, /\/api\/quant\/binance/);
});

test('Server serves the allowlisted public proxy and keeps trading locks OFF', () => {
  assert.match(server, /require\('\.\/lib\/quant-binance-proxy'\)/);
  assert.match(server, /url\.pathname === '\/api\/quant\/binance'/);
  assert.match(server, /buildPublicFuturesRequest\(url\.searchParams\)/);
  assert.match(server, /QUANT_BINANCE_UNAVAILABLE/);
  assert.match(server, /QUANT_BINANCE_LOCAL_RATE_LIMITED/);
  assert.match(server, /quantBinanceLimited\(ip\)/);
  for (const flag of ['live_execution_enabled: false', 'order_submission_enabled: false', 'withdrawal_enabled: false']) {
    assert.match(server, new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
