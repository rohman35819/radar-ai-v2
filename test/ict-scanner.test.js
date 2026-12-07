'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  TIMEFRAMES, parseCandles, findPivots, findFairValueGap, analyzeIct, createIctScannerService
} = require('../lib/ict-scanner');

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function candle(openTime, open, high, low, close, closeTime) {
  return [openTime, String(open), String(high), String(low), String(close), '1000', closeTime, '0', 10, '500', '0', '0'];
}

test('ICT scanner exposes the six requested timeframes including a 4h structure bridge', () => {
  assert.deepEqual(Object.keys(TIMEFRAMES), ['5m', '15m', '1h', '4h', '1d', '1w']);
});

test('only fully closed and structurally valid candles enter the ICT calculation', () => {
  const now = 1_000_000;
  const rows = [candle(100, 10, 12, 9, 11, 199), candle(200, 11, 13, 10, 12, 1_000_001)];
  const parsed = parseCandles(rows, now);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].close, 11);
});

test('swing pivots and three-candle fair value gaps are detected deterministically', () => {
  const now = 9_000_000;
  const candles = [];
  for (let i = 0; i < 9; i += 1) {
    const openTime = now - (10 - i) * 300_000;
    candles.push({ openTime, open: 100, high: 101 + (i === 4 ? 5 : 0), low: 99 - (i === 2 ? 3 : 0), close: 100, closeTime: openTime + 299_999 });
  }
  candles[6] = { ...candles[6], low: 103, high: 105, close: 104 };
  const pivots = findPivots(candles);
  assert.ok(pivots.highs.some((item) => item.price === 106));
  const gapCandles = [
    { ...candles[0], high: 100, low: 98 },
    { ...candles[1], high: 104, low: 101 },
    { ...candles[2], high: 108, low: 103 }
  ];
  const gap = findFairValueGap(gapCandles, 'BULLISH');
  assert.deepEqual({ lower: gap.lower, upper: gap.upper, type: gap.type }, { lower: 100, upper: 103, type: 'FVG' });
});

test('partially traded bullish FVG is marked mitigated before a full fill', () => {
  const candles = [
    { openTime: 1, open: 99, high: 100, low: 98, close: 99, closeTime: 2 },
    { openTime: 3, open: 102, high: 104, low: 101, close: 103, closeTime: 4 },
    { openTime: 5, open: 106, high: 108, low: 103, close: 107, closeTime: 6 },
    { openTime: 7, open: 104, high: 106, low: 102, close: 103, closeTime: 8 }
  ];
  assert.equal(findFairValueGap(candles, 'BULLISH'), null);
});

test('partially traded bearish FVG is marked mitigated before a full fill', () => {
  const candles = [
    { openTime: 1, open: 111, high: 112, low: 110, close: 111, closeTime: 2 },
    { openTime: 3, open: 108, high: 109, low: 106, close: 107, closeTime: 4 },
    { openTime: 5, open: 106, high: 107, low: 104, close: 105, closeTime: 6 },
    { openTime: 7, open: 106, high: 108, low: 104, close: 107, closeTime: 8 }
  ];
  assert.equal(findFairValueGap(candles, 'BEARISH'), null);
});

test('ICT analysis fails closed when candle history is insufficient', () => {
  assert.equal(analyzeIct('BTCUSDT', '5m', [], Date.now()), null);
  assert.equal(analyzeIct('BTCUSDT', '5m', Array.from({ length: 34 }, (_, i) => candle(i + 1, 100, 101, 99, 100, i + 2)), 1000), null);
});

test('scanner ranks active liquid USDT perpetual pairs and returns timeframe scan coverage', async () => {
  const now = 2_000_000_000_000;
  const calls = [];
  const symbols = ['BTCUSDT', 'ETHUSDT', 'ILLQUSDT'].map((symbol) => ({
    symbol, status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT'
  }));
  const tickers = [
    { symbol: 'BTCUSDT', quoteVolume: '900000000', lastPrice: '65000', priceChangePercent: '2' },
    { symbol: 'ETHUSDT', quoteVolume: '300000000', lastPrice: '3500', priceChangePercent: '1' },
    { symbol: 'ILLQUSDT', quoteVolume: '500', lastPrice: '1', priceChangePercent: '-5' }
  ];
  const history = Array.from({ length: 120 }, (_, i) => {
    const openTime = now - (121 - i) * 300_000;
    const close = 100 + Math.sin(i / 3);
    return candle(openTime, close, close + 1, close - 1, close + 0.1, openTime + 299_999);
  });
  const service = createIctScannerService({
    now: () => now, concurrency: 2, minQuoteVolume: 1_000_000,
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith('/fapi/v1/exchangeInfo')) return response({ symbols });
      if (url.endsWith('/fapi/v1/ticker/24hr')) return response(tickers);
      if (url.includes('/fapi/v1/klines?')) return response(history);
      throw new Error('Unexpected URL ' + url);
    }
  });
  const result = await service.scan({ limit: 10, timeframes: ['5m'] });
  assert.equal(result.status, 'success');
  assert.equal(result.universe.scanned, 2);
  assert.equal(result.timeframes['5m'].scanned, 2);
  assert.equal(result.errors, 0);
  assert.ok(calls.some((url) => url.includes('symbol=BTCUSDT&interval=5m')));
  assert.ok(!calls.some((url) => url.includes('ILLQUSDT')));
});


test('scanner stops issuing candle requests when Binance rate-limits the first batch', async () => {
  const now = 2_000_000_000_000;
  const symbols = Array.from({ length: 10 }, (_, i) => ({
    symbol: 'COIN' + String(i).padStart(2, '0') + 'USDT',
    status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT'
  }));
  const tickers = symbols.map((item) => ({ symbol: item.symbol, quoteVolume: '5000000' }));
  let candleCalls = 0;
  const service = createIctScannerService({
    now: () => now, concurrency: 2,
    fetchImpl: async (url) => {
      if (url.endsWith('/fapi/v1/exchangeInfo')) return response({ symbols });
      if (url.endsWith('/fapi/v1/ticker/24hr')) return response(tickers);
      if (url.includes('/fapi/v1/klines?')) { candleCalls += 1; return response({ code: -1003 }, 429); }
      throw new Error('Unexpected URL ' + url);
    }
  });
  await assert.rejects(() => service.scan({ limit: 10, timeframes: ['5m'] }), { code: 'BINANCE_FUTURES_HTTP_429' });
  assert.ok(candleCalls <= 2, 'do not fan out more candle requests after a rate-limit response');
});

test('scanner rejects unknown timeframes instead of silently changing the request', async () => {
  const service = createIctScannerService({ fetchImpl: async () => response([]) });
  await assert.rejects(() => service.scan({ timeframes: ['2m'] }), { code: 'INVALID_ICT_TIMEFRAME' });
});

test('ICT scanner page is linked from the dashboard and renders provider data safely', () => {
  const html = fs.readFileSync(require.resolve('../public/ict-scanner.html'), 'utf8');
  const dashboard = fs.readFileSync(require.resolve('../public/index.html'), 'utf8');
  const js = fs.readFileSync(require.resolve('../public/ict-scanner.js'), 'utf8');
  assert.match(dashboard, /href="\/ict-scanner\.html"/);
  assert.match(html, /data-timeframe="5m"/);
  assert.match(html, /data-timeframe="15m"/);
  assert.match(html, /data-timeframe="1w"/);
  assert.match(html, /ict-scanner\.js/);
  assert.match(js, /textContent/);
  assert.doesNotMatch(js, /innerHTML\s*=/);
  assert.doesNotMatch(js, /eval\s*\(/);
});
