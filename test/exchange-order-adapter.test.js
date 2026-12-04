'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createBinanceTestnetOrderAdapter, OrderAdapterError } = require('../lib/exchange-hub/order-adapter');

const response = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

test('adapter selalu fail-closed bila testnet gate tidak aktif atau credential tidak ada', async () => {
  const closed = createBinanceTestnetOrderAdapter({ env: {} });
  assert.equal(closed.status().live_orders_supported, false);
  await assert.rejects(closed.placeMarketOrder({}), e => e.code === 'TESTNET_ORDER_GATE_CLOSED');
  const noKeys = createBinanceTestnetOrderAdapter({ env: { BINANCE_TESTNET_ENABLED: '1', BINANCE_TESTNET_TRADING_ENABLED: '1' } });
  await assert.rejects(noKeys.placeMarketOrder({}), e => e.code === 'TESTNET_CREDENTIALS_NOT_CONFIGURED');
});

test('adapter validates inputs and caps testnet notional before sending an order', async () => {
  let calls = 0;
  const api = createBinanceTestnetOrderAdapter({
    env: { BINANCE_TESTNET_ENABLED: '1', BINANCE_TESTNET_TRADING_ENABLED: '1', BINANCE_TESTNET_API_KEY: 'key', BINANCE_TESTNET_API_SECRET: 'secret' },
    fetchImpl: async () => { calls++; return response({}); },
  });
  await assert.rejects(api.placeMarketOrder({ symbol: 'BTCUSDT', side: 'HOLD', quantity: 1, clientOrderId: 'radar-test-0001' }), e => e.code === 'INVALID_SIDE');
  assert.equal(calls, 0);
});

test('adapter signs requests server-side and submits only bounded market orders to Futures Testnet', async () => {
  const key = 'test-key', secret = 'test-secret', calls = [];
  const api = createBinanceTestnetOrderAdapter({
    env: { BINANCE_TESTNET_ENABLED: '1', BINANCE_TESTNET_TRADING_ENABLED: '1', BINANCE_TESTNET_API_KEY: key, BINANCE_TESTNET_API_SECRET: secret, BINANCE_TESTNET_MAX_NOTIONAL_USDT: '100' },
    now: () => 1700000000000,
    fetchImpl: async (url, init) => {
      const u = new URL(url); calls.push({ u, init });
      if (init.headers['X-MBX-APIKEY']) {
        const signature = u.searchParams.get('signature'); u.searchParams.delete('signature');
        const unsigned = new URLSearchParams(u.searchParams); // signature is calculated over params before signature
        assert.equal(signature, crypto.createHmac('sha256', secret).update(unsigned.toString()).digest('hex'));
      }
      if (u.pathname === '/fapi/v1/order' && init.method === 'GET') return response({ code: -2013, msg: 'Order does not exist.' }, false, 400);
      if (u.pathname === '/fapi/v1/exchangeInfo') return response({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '100' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] });
      if (u.pathname === '/fapi/v1/ticker/price') return response({ price: '50000' });
      if (u.pathname === '/fapi/v1/order' && init.method === 'POST') return response({ orderId: 123, clientOrderId: 'radar-test-0001', symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', status: 'FILLED', executedQty: '0.001', avgPrice: '50000', updateTime: 1700000000000 });
      throw new Error('unexpected endpoint');
    },
  });
  const result = await api.placeMarketOrder({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.001, clientOrderId: 'radar-test-0001' });
  assert.equal(result.accepted, true);
  assert.equal(result.environment, 'testnet');
  assert.equal(result.order.status, 'FILLED');
  assert.equal(calls.filter(x => x.init.method === 'POST').length, 1);
  assert.equal(calls.some(x => x.u.hostname === 'fapi.binance.com'), false);
});

test('adapter rejects invalid lot size and never POSTs', async () => {
  let posted = false;
  const api = createBinanceTestnetOrderAdapter({
    env: { BINANCE_TESTNET_ENABLED: '1', BINANCE_TESTNET_TRADING_ENABLED: '1', BINANCE_TESTNET_API_KEY: 'key', BINANCE_TESTNET_API_SECRET: 'secret' },
    fetchImpl: async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/fapi/v1/order') return response({ code: -2013 }, false, 400);
      if (u.pathname === '/fapi/v1/exchangeInfo') return response({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '0.01', minQty: '0.01', maxQty: '100' }] }] });
      if (u.pathname === '/fapi/v1/ticker/price') return response({ price: '50000' });
      if (init.method === 'POST') posted = true;
      return response({});
    },
  });
  await assert.rejects(api.placeMarketOrder({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.001, clientOrderId: 'radar-test-0002' }), e => e.code === 'QUANTITY_FILTER_FAILED');
  assert.equal(posted, false);
});

test('HTTP order route requires the server admin token and does not invoke a live exchange', async () => {
  const { createApp } = require('../server');
  const previous = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = 'test-admin-token';
  const state = { tokens: [], fundamentals: {}, vol10m: {}, health: {}, news: [], unlocks: [], alerts: [], lastOk: null, lastRefresh: null };
  const app = createApp({ state });
  await new Promise(resolve => app.server.listen(0, resolve));
  try {
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const denied = await fetch(base + '/api/exchanges/binance/testnet/orders', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.001, clientOrderId: 'radar-test-0003' }),
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'ORDER_AUTH_REQUIRED');
    const gated = await fetch(base + '/api/exchanges/binance/testnet/orders', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'test-admin-token' },
      body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.001, clientOrderId: 'radar-test-0003' }),
    });
    assert.equal(gated.status, 403);
    assert.equal((await gated.json()).code, 'TESTNET_ORDER_GATE_CLOSED');
  } finally {
    app.stop();
    if (previous === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = previous;
  }
});

test('adapter pins the Binance Futures Testnet host even if a production URL override is supplied', async () => {
  const hosts = [];
  const api = createBinanceTestnetOrderAdapter({
    env: { BINANCE_TESTNET_ENABLED: '1', BINANCE_TESTNET_TRADING_ENABLED: '1', BINANCE_TESTNET_API_KEY: 'key', BINANCE_TESTNET_API_SECRET: 'secret', BINANCE_FUTURES_TESTNET_BASE: 'https://fapi.binance.com' },
    fetchImpl: async (url) => { hosts.push(new URL(url).hostname); return response({ code: -2013 }, false, 400); },
  });
  await assert.rejects(api.placeMarketOrder({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.001, clientOrderId: 'radar-test-override' }), e => e.code === 'BINANCE_TESTNET_API_2013');
  assert.ok(hosts.length >= 1);
  assert.ok(hosts.every(host => host === 'testnet.binancefuture.com'));
});

test('adapter reconciles an ambiguous upstream response by client order id without a second POST', async () => {
  const methods = [];
  const api = createBinanceTestnetOrderAdapter({
    env: { BINANCE_TESTNET_ENABLED: '1', BINANCE_TESTNET_TRADING_ENABLED: '1', BINANCE_TESTNET_API_KEY: 'key', BINANCE_TESTNET_API_SECRET: 'secret', BINANCE_TESTNET_MAX_NOTIONAL_USDT: '100' },
    fetchImpl: async (url, init) => {
      const u = new URL(url); methods.push({ path: u.pathname, method: init.method });
      if (u.pathname === '/fapi/v1/order' && init.method === 'GET') {
        if (methods.filter(x => x.path === '/fapi/v1/order' && x.method === 'POST').length === 0) return response({ code: -2013 }, false, 400);
        return response({ orderId: 987, clientOrderId: 'radar-test-ambiguous', symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', status: 'FILLED', executedQty: '0.001', avgPrice: '50000', updateTime: 1700000000000 });
      }
      if (u.pathname === '/fapi/v1/exchangeInfo') return response({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', filters: [{ filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '100' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] });
      if (u.pathname === '/fapi/v1/ticker/price') return response({ price: '50000' });
      if (u.pathname === '/fapi/v1/order' && init.method === 'POST') return response({}, false, 500);
      throw new Error('unexpected endpoint');
    },
  });
  const result = await api.placeMarketOrder({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.001, clientOrderId: 'radar-test-ambiguous' });
  assert.equal(result.order.order_id, '987');
  assert.equal(methods.filter(x => x.path === '/fapi/v1/order' && x.method === 'POST').length, 1);
});
