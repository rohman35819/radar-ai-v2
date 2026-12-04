'use strict';

// TypeScript source for the Binance USD-M Futures TESTNET order adapter.
// Compiled to lib/exchange-hub/order-adapter.js by scripts/build-exchange.js.
const crypto = require('crypto');

class OrderAdapterError extends Error {
  constructor(code, status = 400) { super(code); this.name = 'OrderAdapterError'; this.code = code; this.status = status; }
}

function createBinanceTestnetOrderAdapter({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const enabled = () => env.BINANCE_TESTNET_ENABLED === '1' && env.BINANCE_TESTNET_TRADING_ENABLED === '1';
  const configured = () => Boolean(env.BINANCE_TESTNET_API_KEY && env.BINANCE_TESTNET_API_SECRET);
  const base = String(env.BINANCE_FUTURES_TESTNET_BASE || 'https://testnet.binancefuture.com').replace(/\/+$/, '');
  const maxNotional = Number(env.BINANCE_TESTNET_MAX_NOTIONAL_USDT || 25);
  const request = async (method, pathname, params = {}, signed = false) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) query.set(key, String(value));
    const headers = { accept: 'application/json' };
    if (signed) {
      query.set('recvWindow', '5000');
      query.set('timestamp', String(now()));
      query.set('signature', crypto.createHmac('sha256', env.BINANCE_TESTNET_API_SECRET).update(query.toString().replace(/&signature=[^&]+$/, '')).digest('hex'));
      headers['X-MBX-APIKEY'] = env.BINANCE_TESTNET_API_KEY;
    }
    let response;
    try {
      response = await fetchImpl(base + pathname + (query.size ? '?' + query.toString() : ''), {
        method, headers, signal: AbortSignal.timeout(8000),
      });
    } catch { throw new OrderAdapterError('BINANCE_TESTNET_NETWORK_ERROR', 502); }
    let body;
    try { body = await response.json(); } catch { throw new OrderAdapterError('BINANCE_TESTNET_INVALID_RESPONSE', 502); }
    if (!response.ok || (body && typeof body.code === 'number' && body.code < 0)) {
      if (response.status >= 500) throw new OrderAdapterError('BINANCE_TESTNET_AMBIGUOUS_UPSTREAM', 502);
      const code = body && Number.isFinite(Number(body.code)) ? 'BINANCE_TESTNET_API_' + Math.abs(Number(body.code)) : 'BINANCE_TESTNET_HTTP_' + response.status;
      throw new OrderAdapterError(code, response.status === 429 ? 429 : 502);
    }
    return body;
  };
  const status = () => ({
    enabled: enabled(), configured: configured(), environment: 'testnet',
    live_orders_supported: false, live_trading_enabled: false,
    ready: enabled() && configured(),
  });
  const placeMarketOrder = async (input) => {
    if (!enabled()) throw new OrderAdapterError('TESTNET_ORDER_GATE_CLOSED', 403);
    if (!configured()) throw new OrderAdapterError('TESTNET_CREDENTIALS_NOT_CONFIGURED', 409);
    const symbol = String(input && input.symbol || '').trim().toUpperCase();
    const side = String(input && input.side || '').toUpperCase();
    const quantity = Number(input && input.quantity);
    const clientOrderId = String(input && input.clientOrderId || '');
    if (!/^[A-Z0-9]{5,20}$/.test(symbol)) throw new OrderAdapterError('INVALID_SYMBOL');
    if (!['BUY', 'SELL'].includes(side)) throw new OrderAdapterError('INVALID_SIDE');
    if (!Number.isFinite(quantity) || quantity <= 0) throw new OrderAdapterError('INVALID_QUANTITY');
    if (!/^[a-zA-Z0-9_-]{8,36}$/.test(clientOrderId)) throw new OrderAdapterError('INVALID_CLIENT_ORDER_ID');
    if (!Number.isFinite(maxNotional) || maxNotional <= 0 || maxNotional > 100) throw new OrderAdapterError('INVALID_TESTNET_RISK_CAP', 500);

    // Resolve an earlier submission by the same client ID before ever sending another POST.
    try {
      const existing = await request('GET', '/fapi/v1/order', { symbol, origClientOrderId: clientOrderId }, true);
      if (existing && existing.orderId) return { accepted: true, duplicate: true, environment: 'testnet', order: sanitize(existing) };
    } catch (error) {
      if (!['BINANCE_TESTNET_API_2013'].includes(error.code)) throw error;
    }

    const [info, ticker] = await Promise.all([
      request('GET', '/fapi/v1/exchangeInfo'),
      request('GET', '/fapi/v1/ticker/price', { symbol }),
    ]);
    const market = (info.symbols || []).find(item => item.symbol === symbol && item.status === 'TRADING');
    if (!market) throw new OrderAdapterError('SYMBOL_NOT_TRADING', 400);
    const filters = Object.fromEntries((market.filters || []).map(item => [item.filterType, item]));
    const lot = filters.MARKET_LOT_SIZE && Number(filters.MARKET_LOT_SIZE.stepSize) > 0
      ? filters.MARKET_LOT_SIZE : filters.LOT_SIZE;
    const step = Number(lot && lot.stepSize);
    const minQty = Number(lot && lot.minQty);
    const maxQty = Number(lot && lot.maxQty);
    if (!step || quantity < minQty || quantity > maxQty || Math.abs(quantity / step - Math.round(quantity / step)) > 1e-8) {
      throw new OrderAdapterError('QUANTITY_FILTER_FAILED', 400);
    }
    const price = Number(ticker && ticker.price);
    if (!Number.isFinite(price) || price <= 0 || quantity * price > maxNotional) throw new OrderAdapterError('TESTNET_NOTIONAL_LIMIT_EXCEEDED', 400);
    const notionalFilter = filters.MIN_NOTIONAL || filters.NOTIONAL;
    const minNotional = Number(notionalFilter && (notionalFilter.notional || notionalFilter.minNotional)) || 0;
    if (quantity * price < minNotional) throw new OrderAdapterError('MIN_NOTIONAL_FILTER_FAILED', 400);

    const payload = { symbol, side, type: 'MARKET', quantity: String(quantity), newClientOrderId: clientOrderId, newOrderRespType: 'RESULT' };
    let result;
    try {
      result = await request('POST', '/fapi/v1/order', payload, true);
    } catch (error) {
      // A timeout/network failure after POST is ambiguous. Query by the unique client ID; never retry POST.
      if (!['BINANCE_TESTNET_NETWORK_ERROR', 'BINANCE_TESTNET_INVALID_RESPONSE', 'BINANCE_TESTNET_AMBIGUOUS_UPSTREAM'].includes(error.code)) throw error;
      try {
        result = await request('GET', '/fapi/v1/order', { symbol, origClientOrderId: clientOrderId }, true);
      } catch { throw new OrderAdapterError('ORDER_RESULT_UNKNOWN_NO_RETRY', 504); }
      if (!result || !result.orderId) throw new OrderAdapterError('ORDER_RESULT_UNKNOWN_NO_RETRY', 504);
    }
    return { accepted: true, duplicate: false, environment: 'testnet', order: sanitize(result) };
  };
  const sanitize = (order) => ({
    order_id: String(order.orderId || ''), client_order_id: String(order.clientOrderId || ''),
    symbol: String(order.symbol || ''), side: String(order.side || ''),
    type: String(order.type || ''), status: String(order.status || ''),
    executed_qty: String(order.executedQty || '0'), avg_price: String(order.avgPrice || '0'),
    update_time: Number(order.updateTime || now()),
  });
  return { status, placeMarketOrder };
}

module.exports = { createBinanceTestnetOrderAdapter, OrderAdapterError };
