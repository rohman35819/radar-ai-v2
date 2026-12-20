'use strict';

/**
 * Read-only allowlist builder for the public Binance USDM Futures proxy used by
 * the Quant Trading canvas. No credentials, no arbitrary host, no private
 * endpoint, no header forwarding. Pure function: safe to unit test offline.
 */

const BASE_URL = 'https://fapi.binance.com';

const ENDPOINTS = Object.freeze({
  '/fapi/v1/klines': { cacheSeconds: 30 },
  '/fapi/v1/ticker/bookTicker': { cacheSeconds: 2 },
  '/fapi/v1/ticker/price': { cacheSeconds: 3 },
  '/fapi/v1/ticker/24hr': { cacheSeconds: 5 },
  '/fapi/v1/premiumIndex': { cacheSeconds: 3 },
  '/fapi/v1/exchangeInfo': { cacheSeconds: 3600 },
  '/fapi/v1/depth': { cacheSeconds: 2 },
  '/fapi/v1/aggTrades': { cacheSeconds: 1 },
  '/fapi/v1/fundingRate': { cacheSeconds: 60 },
  '/fapi/v1/openInterest': { cacheSeconds: 5 },
  '/futures/data/globalLongShortAccountRatio': { cacheSeconds: 60 }
});

// Any USDT-margined futures symbol is accepted syntactically. Actual instrument
// eligibility (status, contractType, marginAsset, filters) is decided by the
// public exchangeInfo endpoint and upstream Binance; no spot-only symbol is
// assumed to be tradable as a future.
const SYMBOL_PATTERN = /^[A-Z0-9]{1,20}USDT$/;
const INTERVALS = Object.freeze(['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d']);
const DEPTH_LIMITS = Object.freeze([5, 10, 20, 50, 100]);

function reject(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

/**
 * @param {URLSearchParams} params
 * @returns {{ url: string, endpoint: string, cacheSeconds: number }}
 */
function buildPublicFuturesRequest(params) {
  if (!params || typeof params.get !== 'function') reject('INVALID_QUANT_BINANCE_PATH');
  const endpoint = String(params.get('path') || '');
  if (!Object.prototype.hasOwnProperty.call(ENDPOINTS, endpoint)) reject('INVALID_QUANT_BINANCE_PATH');
  const symbol = String(params.get('symbol') || '').toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) reject('INVALID_QUANT_BINANCE_SYMBOL');

  const query = new URLSearchParams();
  query.set('symbol', symbol);
  const rawLimit = params.get('limit');
  const limit = rawLimit === null ? null : Number(rawLimit);

  if (endpoint === '/fapi/v1/klines') {
    const interval = String(params.get('interval') || '');
    if (!INTERVALS.includes(interval)) reject('INVALID_QUANT_BINANCE_INTERVAL');
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 500)) reject('INVALID_QUANT_BINANCE_LIMIT');
    query.set('interval', interval);
    query.set('limit', String(limit === null ? 120 : limit));
  } else if (endpoint === '/fapi/v1/depth') {
    if (limit !== null && !DEPTH_LIMITS.includes(limit)) reject('INVALID_QUANT_BINANCE_LIMIT');
    query.set('limit', String(limit === null ? 10 : limit));
  } else if (endpoint === '/fapi/v1/aggTrades') {
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) reject('INVALID_QUANT_BINANCE_LIMIT');
    query.set('limit', String(limit === null ? 1000 : limit));
  } else if (endpoint === '/fapi/v1/fundingRate') {
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100)) reject('INVALID_QUANT_BINANCE_LIMIT');
    query.set('limit', String(limit === null ? 100 : limit));
  } else if (endpoint === '/futures/data/globalLongShortAccountRatio') {
    const period = String(params.get('period') || '5m');
    if (!INTERVALS.includes(period)) reject('INVALID_QUANT_BINANCE_INTERVAL');
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 500)) reject('INVALID_QUANT_BINANCE_LIMIT');
    query.set('period', period);
    query.set('limit', String(limit === null ? 100 : limit));
  }

  return Object.freeze({
    url: `${BASE_URL}${endpoint}?${query.toString()}`,
    endpoint,
    cacheSeconds: ENDPOINTS[endpoint].cacheSeconds
  });
}

module.exports = {
  BASE_URL,
  ENDPOINTS: Object.keys(ENDPOINTS),
  SYMBOL_PATTERN,
  INTERVALS,
  DEPTH_LIMITS,
  buildPublicFuturesRequest
};
