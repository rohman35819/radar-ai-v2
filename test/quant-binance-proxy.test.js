'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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
    '/fapi/v1/depth'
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
  assert.equal(buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: '4USDT', interval: '5m', limit: '5' })).url,
    `${BASE_URL}/fapi/v1/klines?symbol=4USDT&interval=5m&limit=5`);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'DOGE', interval: '5m' })), /INVALID_QUANT_BINANCE_SYMBOL/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '3s' })), /INVALID_QUANT_BINANCE_INTERVAL/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '5m', limit: '5000' })), /INVALID_QUANT_BINANCE_LIMIT/);
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '5m', limit: '1.5' })), /INVALID_QUANT_BINANCE_LIMIT/);
  assert.ok(SYMBOL_PATTERN.test('BTCUSDT') && SYMBOL_PATTERN.test('ASTERUSDT'));
  assert.equal(INTERVALS.length, 7);
  const weekly = buildPublicFuturesRequest(params({ path: '/fapi/v1/klines', symbol: 'BTCUSDT', interval: '1w', limit: '120' }));
  assert.equal(weekly.url, `${BASE_URL}/fapi/v1/klines?symbol=BTCUSDT&interval=1w&limit=120`);
  assert.equal(weekly.cacheSeconds, 30);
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

test('mark price, exchange filters and tickers stay public and bounded', () => {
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
  assert.throws(() => buildPublicFuturesRequest(params({ path: '/fapi/v1/premiumIndex', symbol: 'DOGE' })), /INVALID_QUANT_BINANCE_SYMBOL/);
  assert.doesNotMatch(mark.url + info.url + ticker.url + price.url, /DO_NOT_FORWARD|apiKey|recvWindow/i);
});
