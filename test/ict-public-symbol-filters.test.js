'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const load = () => import('../src/paper/symbol-filters.mts');

// Synthetic payload mirrors the documented Binance /fapi/v1/exchangeInfo shape;
// it is used only for fail-closed parser regression (not as market evidence).
const exchangeInfoFixture = (overrides = {}) => ({
  symbols: [{
    symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT',
    filters: [
      { filterType: 'PRICE_FILTER', tickSize: '0.10', minPrice: '0.10', maxPrice: '1000000' },
      { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000' },
      { filterType: 'MIN_NOTIONAL', notional: '5' },
    ],
    ...overrides,
  }],
});

test('public exchangeInfo parser maps canonical SymbolFilters deterministically', async () => {
  const { parsePublicExchangeInfoFilters, publicExchangeInfoUrl } = await load();
  const parsed = parsePublicExchangeInfoFilters(exchangeInfoFixture(), 'BTCUSDT');
  assert.deepEqual(parsed.filters, {
    tick_size: 0.1, step_size: 0.001, min_quantity: 0.001, max_quantity: 1000, min_notional: 5,
  });
  assert.equal(parsed.tickSize, '0.10');
  assert.equal(parsed.status, 'TRADING');
  assert.equal(publicExchangeInfoUrl('https://proxy.example/apis', 'BTCUSDT'),
    'https://proxy.example/apis/api/quant/binance?path=%2Ffapi%2Fv1%2FexchangeInfo&symbol=BTCUSDT');
});

test('public exchangeInfo parser fails closed on non-trading, missing or malformed filters', async () => {
  const { parsePublicExchangeInfoFilters } = await load();
  assert.throws(() => parsePublicExchangeInfoFilters(exchangeInfoFixture({ status: 'BREAK' }), 'BTCUSDT'),
    /SYMBOL_NOT_TRADING/);
  assert.throws(() => parsePublicExchangeInfoFilters(exchangeInfoFixture({ contractType: 'CM' }), 'BTCUSDT'),
    /SYMBOL_NOT_TRADING/);
  assert.throws(() => parsePublicExchangeInfoFilters(exchangeInfoFixture({ symbol: 'ETHUSDT' }), 'BTCUSDT'),
    /SYMBOL_FILTER_MISSING/);
  assert.throws(() => parsePublicExchangeInfoFilters({
    symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT',
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0' },
        { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000' }] }],
  }, 'BTCUSDT'), /SYMBOL_FILTER_VALUE_INVALID/);
  assert.throws(() => parsePublicExchangeInfoFilters(null, 'BTCUSDT'), /EXCHANGEINFO_SCHEMA_INVALID/);
});

test('public exchangeInfo parser supports NOTIONAL fallback and rejects bad symbol', async () => {
  const { parsePublicExchangeInfoFilters, publicExchangeInfoUrl } = await load();
  const payload = exchangeInfoFixture();
  payload.symbols[0].filters = payload.symbols[0].filters.filter((f) => f.filterType !== 'MIN_NOTIONAL');
  payload.symbols[0].filters.push({ filterType: 'NOTIONAL', minNotional: '5.5' });
  assert.equal(parsePublicExchangeInfoFilters(payload, 'BTCUSDT').filters.min_notional, 5.5);
  assert.throws(() => publicExchangeInfoUrl('https://proxy.example', 'BTC'), /SYMBOL_INVALID/);
});

test('cycle driver consumes public exchangeInfo and passes filters to decision sizing', () => {
  const driver = fs.readFileSync(path.join(__dirname, '../scripts/ict-quant-paper-cycle.mjs'), 'utf8');
  assert.match(driver, /\/fapi\/v1\/exchangeInfo/);
  assert.match(driver, /parsePublicExchangeInfoFilters\(infoRaw, symbol\)/);
  assert.match(driver, /sizeAcceptedDecision\(raw, config, \{ current_exposure: 0, filters: publicFilters\.filters \}\)/);
  assert.match(driver, /tick_size_source: 'binance_usdm_public_exchangeInfo'/);
  assert.doesNotMatch(driver, /binance_usdm_public_metadata_label/);
});

test('opt-in live public Binance exchangeInfo data validates BTCUSDT filters', { skip: process.env.RADAR_TEST_PUBLIC_EXCHANGEINFO !== '1' }, async (t) => {
  const { parsePublicExchangeInfoFilters } = await load();
  const url = process.env.RADAR_TEST_PUBLIC_EXCHANGEINFO_URL
    || 'https://fapi.binance.com/fapi/v1/exchangeInfo?symbol=BTCUSDT';
  let text;
  try {
    text = execFileSync('curl', ['-sS', '--max-time', '20', url], { encoding: 'utf8' });
  } catch (error) {
    t.skip(`public exchangeInfo endpoint unreachable in this environment: ${error.message.slice(0, 120)}`);
    return;
  }
  const parsed = parsePublicExchangeInfoFilters(JSON.parse(text), 'BTCUSDT');
  assert.equal(parsed.tickSize, '0.01');
  assert.ok(parsed.filters.step_size > 0);
  assert.ok(parsed.filters.min_notional >= 0);
});
