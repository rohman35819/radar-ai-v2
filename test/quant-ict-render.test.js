'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/quant-ict.js'), 'utf8');

class Element {
  constructor(tag, className, text) {
    this.tag = tag;
    this.className = className || '';
    this._text = text === undefined ? '' : String(text);
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this.classList = { add: () => {}, toggle: () => {} };
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  querySelectorAll(selector) {
    return selector === '[data-timeframe]' ? this.timeframeButtons || [] : [];
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text; }
  get deepText() {
    return [this._text, ...this.children.map((child) => child.deepText || child._text || '')].join(' | ');
  }
}

function makeHarness() {
  const map = new Map();
  const get = (selector) => {
    if (!map.has(selector)) map.set(selector, new Element('div'));
    return map.get(selector);
  };
  const tabs = get('#ict-timeframes');
  tabs.timeframeButtons = ['M5', 'M15', 'H1', 'H4', 'D1', 'W1'].map((name) => {
    const button = new Element('button');
    button.dataset.timeframe = name;
    return button;
  });
  const document = {
    readyState: 'complete',
    visibilityState: 'visible',
    createElement: (tag) => new Element(tag),
    querySelector: get,
    addEventListener: () => {},
  };
  const storage = new Map();
  const localStorage = {
    getItem: (key) => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body || '{}') });
    if (String(url).includes('/auth/v1/signup')) {
      return { ok: true, status: 200, json: async () => ({
        access_token: 'fixture-token', refresh_token: 'fixture-refresh',
        expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'fixture-user' },
      }) };
    }
    const action = JSON.parse(options.body).action;
    if (action === 'quant_ict_scanner') {
      return { ok: true, status: 200, json: async () => ({ scanner: {
        timeframe: 'M5', scan_id: 'fixture-scan', scanned_at: '2026-12-08T15:35:00Z',
        candidate_count: 2, signal_count: 0, scan_count: 2, history_window_days: 14,
        results: [
          { symbol: 'BTCUSDT', timeframe: 'M5', status: 'NO_SIGNAL', bias: 'BULLISH', confluence_score: 40,
            setup_types: ['BOS_BULLISH'], last_price: 100,
            details: { reason: 'ICT_CONFLUENCE_INCOMPLETE', structure: { dealingRange: { location: 'DISCOUNT' }, event: { kind: 'BOS_BULLISH' } } } },
          { symbol: 'ETHUSDT', timeframe: 'M5', status: 'STALE', bias: 'NEUTRAL', confluence_score: 0,
            setup_types: [], last_price: null,
            details: { reason: 'SCHEDULED_CANDLE_NOT_FOUND', structure: {} } },
        ],
      } }) };
    }
    if (action === 'quant_ict_scan_history') {
      return { ok: true, status: 200, json: async () => ({ history: { scans: [
        { scan_id: 'fixture-scan', scanned_at: '2026-12-08T15:35:00Z', candidate_count: 2, signal_count: 0, failed_count: 1 },
      ] } }) };
    }
    return { ok: false, status: 400, json: async () => ({ error: 'UNKNOWN_ACTION' }) };
  };
  return { document, localStorage, fetch, calls, get };
}

test('ICT panel renders provenance, structure, stale reason and scan history without a browser', async () => {
  const harness = makeHarness();
  vm.runInNewContext(source, {
    document: harness.document,
    localStorage: harness.localStorage,
    fetch: harness.fetch,
    AbortSignal: { timeout: () => ({}) },
    window: { setInterval: () => 0 },
    Intl,
    setInterval: () => 0,
    console,
  }, { filename: 'quant-ict.js' });

  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));

  const results = harness.get('#ict-results');
  const meta = harness.get('#ict-scan-meta').textContent;
  const history = harness.get('#ict-history').deepText;
  assert.match(meta, /2 siklus tersimpan · jendela 14 hari/);
  assert.ok(results.children.length === 1, 'expected one results grid');
  const cards = results.children[0].children;
  assert.equal(cards.length, 2);
  const text = cards.map((card) => card.deepText).join(' | ');
  assert.match(text, /M5/);
  assert.match(text, /Struktur: DISCOUNT · BOS_BULLISH/);
  assert.match(text, /Alasan data: SCHEDULED_CANDLE_NOT_FOUND/);
  assert.match(history, /Riwayat siklus scan/);
  assert.match(history, /2 koin · 0 setup · 1 gagal\/stale/);
  assert.ok(harness.calls.some((call) => call.body.action === 'quant_ict_scanner'));
  assert.ok(harness.calls.some((call) => call.body.action === 'quant_ict_scan_history'));
  assert.ok(harness.calls.every((call) => !/secret|apiSecret|withdraw/i.test(JSON.stringify(call))));
});
