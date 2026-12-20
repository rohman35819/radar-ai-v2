'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const {
  BASE_URL,
  ENDPOINTS,
  SYMBOL_PATTERN,
  INTERVALS,
  buildPublicFuturesRequest
} = require('../lib/quant-binance-proxy');

const params = (values) => new URLSearchParams(values);

test('public futures proxy only allows the documented read-only endpoints', () => {
  assert.deepEqual([...ENDPOINTS], [
    '/fapi/v1/klines',
    '/fapi/v1/ticker/bookTicker',
    '/fapi/v1/ticker/price',
    '/fapi/v1/ticker/24hr',
    '/fapi/v1/premiumIndex',
    '/fapi/v1/exchangeInfo',
    '/fapi/v1/depth',
    '/fapi/v1/aggTrades',
    '/fapi/v1/fundingRate',
    '/fapi/v1/openInterest',
    '/futures/data/globalLongShortAccountRatio'
  ]);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/account' })), /INVALID_QUANT_BINANCE_PATH/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: 'https://evil.example/fapi/v1/klines' })), /INVALID_QUANT_BINANCE_PATH/);
  assert.throws(() => buildPublicFuturesRequest(new URLSearchParams()), /INVALID_QUANT_BINANCE_PATH/);
});

test('klines request is built from allowlisted symbol, interval and bounded limit', () => {
  const request = buildPublicFuturesRequest(params({
    path: '/fapi/v1/klines', symbol: 'ethusdt', interval: '15m', limit: '120'
  }));
  assert.equal(request.url, `${BASE_URL}/fapi/v1/klines?symbol=ETHUSDT&interval=15m&limit=120`);
  assert.equal(request.cacheSeconds, 30);
  // Full USDT-M universe is accepted syntactically; invalid formats are still rejected.
  assert.equal(buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'DOGEUSDT', interval: '5m', limit: '5' })).url,
    `${BASE_URL}/fapi/v1/klines?symbol=DOGEUSDT&interval=5m&limit=5`);
  assert.equal(buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: '1000000MOGUSDT', interval: '5m', limit: '5' })).url,
    `${BASE_URL}/fapi/v1/klines?symbol=1000000MOGUSDT&interval=5m&limit=5`);
  assert.equal(buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: '4USDT', interval: '5m', limit: '5' })).url,
    `${BASE_URL}/fapi/v1/klines?symbol=4USDT&interval=5m&limit=5`);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'DOGE', interval: '5m' })), /INVALID_QUANT_BINANCE_SYMBOL/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTC-USD', interval: '5m' })), /INVALID_QUANT_BINANCE_SYMBOL/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '3s' })), /INVALID_QUANT_BINANCE_INTERVAL/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '5m', limit: '5000' })), /INVALID_QUANT_BINANCE_LIMIT/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '5m', limit: '1.5' })), /INVALID_QUANT_BINANCE_LIMIT/);
  assert.ok(SYMBOL_PATTERN.test('BTCUSDT') && SYMBOL_PATTERN.test('ASTERUSDT'));
  assert.equal(INTERVALS.length, 9);
});

test('bookTicker and depth requests never forward credentials or extra parameters', () => {
  const ticker = buildPublicFuturesRequest(params({
    path: '/fapi/v1/ticker/bookTicker', symbol: 'BTCUSDT', apiKey: 'LEAK_ME', recvWindow: '999999'
  }));
  assert.equal(ticker.url, `${BASE_URL}/fapi/v1/ticker/bookTicker?symbol=BTCUSDT`);
  assert.equal(ticker.cacheSeconds, 2);
  const depth = buildPublicFuturesRequest(params({ path: '/fapi/v1/depth', symbol: 'SOLUSDT', limit: '20' }));
  assert.equal(depth.url, `${BASE_URL}/fapi/v1/depth?symbol=SOLUSDT&limit=20`);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/depth', symbol: 'SOLUSDT', limit: '500' })), /INVALID_QUANT_BINANCE_LIMIT/);
  assert.doesNotMatch(ticker.url + depth.url, /LEAK_ME|apiKey|recvWindow/i);
});

test('depth limit 100 used by the Edge Quant Agent is allowlisted', () => {
  const request = buildPublicFuturesRequest(params({ path: '/fapi/v1/depth', symbol: 'BTCUSDT', limit: '100' }));
  assert.equal(request.url, `${BASE_URL}/fapi/v1/depth?symbol=BTCUSDT&limit=100`);
  const edge = fs.readFileSync(path.join(root, 'supabase/functions/nexus-quant-agent/index.ts'), 'utf8');
  assert.match(edge, /\/fapi\/v1\/depth", \{ symbol, limit: "100" \}/);
});


test('aggregate trades, funding, open interest and long-short history stay read-only and bounded', () => {
  const trades = buildPublicFuturesRequest(params({
    path: '/fapi/v1/aggTrades', symbol: 'BTCUSDT', limit: '1000', apiKey: 'DO_NOT_FORWARD'
  }));
  assert.equal(trades.url, `${BASE_URL}/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1000`);
  assert.equal(trades.cacheSeconds, 1);
  assert.throws(() => buildPublicFuturesRequest(params({
    path: '/fapi/v1/aggTrades', symbol: 'BTCUSDT', limit: '1001'
  })), /INVALID_QUANT_BINANCE_LIMIT/);
  const funding = buildPublicFuturesRequest(params({
    path: '/fapi/v1/fundingRate', symbol: 'ETHUSDT', limit: '100'
  }));
  assert.equal(funding.url, `${BASE_URL}/fapi/v1/fundingRate?symbol=ETHUSDT&limit=100`);
  const oi = buildPublicFuturesRequest(params({ path: '/fapi/v1/openInterest', symbol: 'SOLUSDT' }));
  assert.equal(oi.url, `${BASE_URL}/fapi/v1/openInterest?symbol=SOLUSDT`);
  const ratio = buildPublicFuturesRequest(params({
    path: '/futures/data/globalLongShortAccountRatio', symbol: 'BNBUSDT', period: '5m', limit: '100'
  }));
  assert.equal(ratio.url, `${BASE_URL}/futures/data/globalLongShortAccountRatio?symbol=BNBUSDT&period=5m&limit=100`);
  assert.throws(() => buildPublicFuturesRequest(params({
    path: '/futures/data/globalLongShortAccountRatio', symbol: 'BNBUSDT', period: '3s'
  })), /INVALID_QUANT_BINANCE_INTERVAL/);
  assert.doesNotMatch(trades.url + funding.url + oi.url + ratio.url, /DO_NOT_FORWARD|apiKey/i);
});

test('mark price, exchange filters and ticker endpoints stay public and bounded', () => {
  const mark = buildPublicFuturesRequest(params({
    path: '/fapi/v1/premiumIndex', symbol: 'BTCUSDT', apiKey: 'DO_NOT_FORWARD'
  }));
  assert.equal(mark.url, `${BASE_URL}/fapi/v1/premiumIndex?symbol=BTCUSDT`);
  assert.equal(mark.cacheSeconds, 3);
  const info = buildPublicFuturesRequest(params({ path: '/fapi/v1/exchangeInfo', symbol: 'SOLUSDT' }));
  assert.equal(info.url, `${BASE_URL}/fapi/v1/exchangeInfo?symbol=SOLUSDT`);
  assert.equal(info.cacheSeconds, 3600);
  const ticker = buildPublicFuturesRequest(params({ path: '/fapi/v1/ticker/24hr', symbol: 'ETHUSDT' }));
  assert.equal(ticker.url, `${BASE_URL}/fapi/v1/ticker/24hr?symbol=ETHUSDT`);
  const price = buildPublicFuturesRequest(params({ path: '/fapi/v1/ticker/price', symbol: 'BNBUSDT' }));
  assert.equal(price.url, `${BASE_URL}/fapi/v1/ticker/price?symbol=BNBUSDT`);
  assert.throws(() => buildPublicFuturesRequest(params({
    path: '/fapi/v1/premiumIndex', symbol: 'DOGE'
  })), /INVALID_QUANT_BINANCE_SYMBOL/);
  const noForward = buildPublicFuturesRequest(params({
    path: '/fapi/v1/exchangeInfo', symbol: 'BTCUSDT', recvWindow: '999999'
  }));
  assert.doesNotMatch(noForward.url, /recvWindow/);
  assert.doesNotMatch(mark.url + info.url + ticker.url + price.url, /DO_NOT_FORWARD|apiKey|recvWindow/i);
});

