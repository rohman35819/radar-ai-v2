'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('BinanceFuturesFeeder records bounded timestamped depth snapshots in memory', async () => {
  const { BinanceFuturesFeeder } = await import('../src/quant/quantFeeder.ts');
  const originalFetch = global.fetch;
  const now = Date.now();
  global.fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    let payload;
    if (path === '/fapi/v1/klines') {
      payload = Array.from({ length: 120 }, (_, index) => {
        const timestamp = now - (119 - index) * 300_000;
        return [timestamp, '100', '102', '99', '101', '1000'];
      });
    } else if (path === '/fapi/v1/ticker/bookTicker') {
      payload = { symbol: 'BTCUSDT', bidPrice: '100', bidQty: '100', askPrice: '101', askQty: '100' };
    } else if (path === '/fapi/v1/depth') {
      payload = { bids: [['100', '100'], ['99.5', '100']], asks: [['101', '100'], ['101.5', '100']] };
    } else if (path === '/fapi/v1/aggTrades') {
      payload = Array.from({ length: 60 }, (_, index) => ({
        a: index + 1, p: '100.5', q: '0.1', T: now - 60_000 + index * 1000, m: index % 2 === 0,
      }));
    } else if (path === '/fapi/v1/fundingRate') {
      payload = [{ fundingTime: now, fundingRate: '0.0001' }];
    } else if (path === '/fapi/v1/openInterest') {
      payload = { time: now, openInterest: '100000' };
    } else if (path === '/futures/data/globalLongShortAccountRatio') {
      payload = [{ timestamp: now, longShortRatio: '1.1' }];
    } else {
      throw new Error('Unexpected feeder path: ' + path);
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const feeder = new BinanceFuturesFeeder({
    baseUrls: ['https://fapi.binance.com'],
    proxyBase: null,
    symbols: ['BTCUSDT'],
    timeframes: ['M5'],
    klineLimit: 120,
    tradeLimit: 100,
    klineRefreshMs: 60_000,
    tickerRefreshMs: 60_000,
    tradeRefreshMs: 60_000,
    derivativesRefreshMs: 60_000,
    requestTimeoutMs: 2_000,
    maxRetries: 0,
    maxConcurrency: 1,
  });

  try {
    feeder.start();
    const deadline = Date.now() + 2_000;
    let data = feeder.getSnapshot().symbols.BTCUSDT;
    while ((!data || data.orderBookHistory.length === 0) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      data = feeder.getSnapshot().symbols.BTCUSDT;
    }
    assert.ok(data);
    assert.equal(data.orderBookHistory.length, 1);
    const point = data.orderBookHistory[0];
    assert.ok(point);
    assert.ok(Number.isFinite(point.timestamp));
    assert.equal(point.orderBook.bids[0].price, 100);
    assert.equal(point.orderBook.asks[0].price, 101);
    assert.ok(data.orderBookHistory.length <= 120);
  } finally {
    feeder.stop();
    global.fetch = originalFetch;
  }
});
