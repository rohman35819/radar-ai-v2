'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectIctSetup, parseBinanceKlines, ICT_TIMEFRAMES } = require('../supabase/functions/nexus-quant-agent/ict.js');

function candlesFrom(closes, intervalMs = 300000, now = 2_000_000_000_000) {
  return closes.map((close, index) => {
    const prior = closes[index - 1] ?? close;
    const openTime = now - (closes.length - index) * intervalMs;
    const open = prior;
    return { openTime, closeTime: openTime + intervalMs - 1, open, high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5, close, volume: 1000 };
  });
}

test('exposes the requested ICT timeframes including weekly', () => {
  assert.deepEqual(Object.keys(ICT_TIMEFRAMES), ['M5', 'M15', 'H1', 'H4', 'D1', 'W1']);
  assert.equal(ICT_TIMEFRAMES.W1.interval, '1w');
});

test('parses Binance kline rows and rejects malformed geometry', () => {
  const rows = [[1000, '10', '12', '9', '11', '100', 1999]];
  assert.deepEqual(parseBinanceKlines(rows)[0], {
    openTime: 1000, open: 10, high: 12, low: 9, close: 11, volume: 100, closeTime: 1999,
  });
  assert.throws(() => parseBinanceKlines([[1000, '10', '8', '9', '11', '100', 1999]]), /KLINE_ROW_INVALID/);
});

test('fails closed when history is insufficient or duplicate', () => {
  const now = 2_000_000_000_000;
  assert.equal(detectIctSetup({ candles: candlesFrom(Array(30).fill(10), 300000, now), timeframe: 'M5', now }).reason,
    'INSUFFICIENT_CLOSED_CANDLES');
  const duplicate = candlesFrom(Array(65).fill(10), 300000, now);
  duplicate[10] = { ...duplicate[10], openTime: duplicate[9].openTime };
  assert.equal(detectIctSetup({ candles: duplicate, timeframe: 'M5', now }).reason, 'DUPLICATE_CANDLE');
});

test('ignores an unfinished final candle and reports only closed-candle history', () => {
  const now = 2_000_000_000_000;
  const candles = candlesFrom(Array(65).fill(10), 300000, now);
  candles.push({ ...candles[64], openTime: now - 1000, closeTime: now + 300000, close: 99, high: 100 });
  const result = detectIctSetup({ candles, timeframe: 'M5', now });
  assert.equal(result.historyReady, 65);
  assert.notEqual(result.lastPrice, 99);
});

test('marks stale market data and rejects unsupported timeframe', () => {
  const now = 2_000_000_000_000;
  const stale = candlesFrom(Array(65).fill(10), 300000, now - 4_000_000);
  assert.equal(detectIctSetup({ candles: stale, timeframe: 'M5', now }).status, 'STALE');
  assert.equal(detectIctSetup({ candles: [], timeframe: 'M2', now }).reason, 'TIMEFRAME_UNSUPPORTED');
});

test('does not claim a trade signal from neutral structure with no ICT confluence', () => {
  const now = 2_000_000_000_000;
  const flat = candlesFrom(Array(80).fill(10), 300000, now);
  const result = detectIctSetup({ candles: flat, timeframe: 'M5', now });
  assert.equal(result.status, 'NO_SIGNAL');
  assert.equal(result.bias, 'NEUTRAL');
  assert.equal(result.confluenceScore, 0);
});

test('detects a displacement-backed bullish FVG without forcing a trade signal', () => {
  const now = 2_000_000_000_000;
  const candles = candlesFrom(Array(80).fill(100), 300000, now);
  candles[77] = { ...candles[77], open: 100, high: 100.2, low: 99.8, close: 100.1 };
  candles[78] = { ...candles[78], open: 100.1, high: 111, low: 100, close: 110 };
  candles[79] = { ...candles[79], open: 110, high: 111.5, low: 110.5, close: 111 };
  const result = detectIctSetup({ candles, timeframe: 'M5', now });
  assert.equal(result.fvg.direction, 'BULLISH');
  assert.equal(result.status, 'NO_SIGNAL');
});

test('rejects a tiny gap without sufficient displacement as an ICT FVG', () => {
  const now = 2_000_000_000_000;
  const candles = candlesFrom(Array(80).fill(100), 300000, now);
  candles[77] = { ...candles[77], open: 100, high: 100.2, low: 99.8, close: 100.1 };
  candles[78] = { ...candles[78], open: 100.1, high: 100.3, low: 100, close: 100.11 };
  candles[79] = { ...candles[79], open: 100.12, high: 100.5, low: 100.25, close: 100.3 };
  const result = detectIctSetup({ candles, timeframe: 'M5', now });
  assert.equal(result.fvg, null);
});

test('score is explicitly a heuristic, not a probability', () => {
  const now = 2_000_000_000_000;
  const result = detectIctSetup({ candles: candlesFrom(Array.from({ length: 80 }, (_, i) => 10 + i * 0.02), 300000, now), timeframe: 'M5', now });
  assert.equal(result.scoreKind, 'HEURISTIC_NOT_PROBABILITY');
});

test('Binance universe selector rotates bounded batches without repeating the first page', () => {
  const { selectUsdmPerpetualUniverse } = require('../supabase/functions/nexus-quant-agent/universe.js');
  const symbols = Array.from({ length: 7 }, (_, index) => ({
    symbol: 'COIN' + index + 'USDT', status: 'TRADING', contractType: 'PERPETUAL',
    quoteAsset: 'USDT', marginAsset: 'USDT',
  }));
  const tickers = symbols.map((item, index) => ({ symbol: item.symbol, quoteVolume: String((7 - index) * 10000000) }));
  const exchangeInfo = { symbols };
  const first = selectUsdmPerpetualUniverse({ exchangeInfo, tickers, maxSymbols: 3, offset: 0 });
  const second = selectUsdmPerpetualUniverse({ exchangeInfo, tickers, maxSymbols: 3, offset: 3 });
  assert.deepEqual(first.map((item) => item.symbol), ['COIN0USDT','COIN1USDT','COIN2USDT']);
  assert.deepEqual(second.map((item) => item.symbol), ['COIN3USDT','COIN4USDT','COIN5USDT']);
  assert.throws(() => selectUsdmPerpetualUniverse({ exchangeInfo, tickers, maxSymbols: 3, offset: -1 }), /OFFSET_INVALID/);
});
