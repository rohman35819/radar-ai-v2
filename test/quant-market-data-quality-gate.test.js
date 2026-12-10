'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const TIMEFRAMES = ['M5', 'M15', 'H1', 'H4', 'D1', 'W1'];
const INTERVALS = {
  M5: 300_000, M15: 900_000, H1: 3_600_000, H4: 14_400_000, D1: 86_400_000, W1: 604_800_000,
  '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000, '1w': 604_800_000,
};
const NOW = 1_800_000_000_000;
const OPTS = { minimumCandles: 6, candleLimit: 6 };

async function loadQuality() {
  return import('../src/quant/marketDataQuality.ts');
}
async function loadEngine() {
  return import('../src/quant/quantEngine.ts');
}
async function loadFeeder() {
  return import('../src/quant/quantFeeder.ts');
}

function makeCandles(intervalMs, { count = 6, close = 101, volume = 12, nowRef = NOW } = {}) {
  const start = nowRef - count * intervalMs - 1;
  return Array.from({ length: count }, (_, i) => {
    const openTime = start + i * intervalMs;
    return { openTime, open: 100, high: 102, low: 99, close, volume };
  });
}

/** Format mentah response Binance /fapi/v1/klines (array 7 elemen). */
function makeRows(intervalMs, options = {}) {
  return makeCandles(intervalMs, options).map((candle) => [
    candle.openTime, String(candle.open), String(candle.high), String(candle.low),
    String(candle.close), String(candle.volume), candle.openTime + intervalMs - 1,
  ]);
}

function makeTicker(symbol) {
  return { symbol, bidPrice: 99.96, bidQty: 3000, askPrice: 100.04, askQty: 3000 };
}
function makeBook() {
  return {
    lastUpdateId: 7,
    bids: [99.96, 99.9, 99.8, 99.7, 99.6].map((price) => [String(price), '3000']),
    asks: [100.04, 100.1, 100.2, 100.3, 100.4].map((price) => [String(price), '3000']),
  };
}

function makeUniverse(symbolNames = ['BTCUSDT', 'ETHUSDT']) {
  const symbols = {};
  for (const symbol of symbolNames) {
    const candlesByTimeframe = {};
    for (const timeframe of TIMEFRAMES) {
      candlesByTimeframe[timeframe] = makeRows(INTERVALS[timeframe]);
    }
    symbols[symbol] = {
      symbol,
      candlesByTimeframe,
      ticker: makeTicker(symbol),
      orderBook: makeBook(),
      updatedAt: NOW,
    };
  }
  return { now: NOW, symbols };
}

test('six timeframes are registered consistently in engine, feeder and quality gate', async () => {
  const engine = await loadEngine();
  const feeder = await loadFeeder();
  const quality = await loadQuality();
  assert.deepEqual([...engine.TIMEFRAMES], ['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1']);
  assert.equal(engine.TIMEFRAME_META.W1.binanceInterval, '1w');
  assert.equal(engine.TIMEFRAME_META.W1.periodsPerYear, 52);
  for (const timeframe of TIMEFRAMES) {
    assert.ok(feeder.DEFAULT_FEEDER_CONFIG.timeframes.includes(timeframe), timeframe);
  }
  assert.deepEqual([...quality.QUALITY_TIMEFRAMES], TIMEFRAMES);
  assert.equal(quality.QUALITY_TIMEFRAME_MS.W1, 604_800_000);
});

test('candle guard rejects empty, duplicate, stale, zero-volume, price and volume anomalies on every timeframe', async () => {
  const q = await loadQuality();
  for (const timeframe of TIMEFRAMES) {
    const intervalMs = q.QUALITY_TIMEFRAME_MS[timeframe];
    const good = makeRows(intervalMs);
    assert.equal(q.parseClosedCandles(good, intervalMs, NOW, OPTS).candles.length, 6, timeframe);

    assert.throws(() => q.parseClosedCandles([], intervalMs, NOW, OPTS), /KLINE_EMPTY/, timeframe);
    const duplicate = [...good]; duplicate[2] = duplicate[1];
    assert.throws(() => q.parseClosedCandles(duplicate, intervalMs, NOW, OPTS), /KLINE_DUPLICATE/, timeframe);
    const unordered = [...good].reverse();
    assert.throws(() => q.parseClosedCandles(unordered, intervalMs, NOW, OPTS), /KLINE_OUT_OF_ORDER/, timeframe);
    const gap = good.filter((_, index) => index !== 2);
    assert.throws(() => q.parseClosedCandles(gap, intervalMs, NOW, OPTS), /KLINE_INTERVAL_GAP/, timeframe);
    assert.throws(() => q.parseClosedCandles(good, intervalMs, NOW + intervalMs * 3, OPTS), /KLINE_DATA_LATE/, timeframe);

    // Posisi row: [openTime, open, high, low, close, volume, closeTime].
    const setAt = (index, position, value) => good.map((row, i) => {
      if (i !== index) return row;
      const copy = [...row]; copy[position] = String(value); return copy;
    });
    assert.throws(() => q.parseClosedCandles(setAt(3, 5, 0), intervalMs, NOW, OPTS), /KLINE_VOLUME_INVALID/, timeframe);
    const priceSpike = setAt(4, 2, 200).map((row, i) => i === 4 ? [...row.slice(0, 4), '180', ...row.slice(5)] : row);
    assert.throws(() => q.parseClosedCandles(priceSpike, intervalMs, NOW, OPTS), /KLINE_PRICE_ANOMALY/, timeframe);
    assert.throws(() => q.parseClosedCandles(setAt(5, 5, 100000), intervalMs, NOW, { ...OPTS, volumeLookback: 3 }), /KLINE_VOLUME_ANOMALY/, timeframe);
  }
});

test('ticker, depth and cross-timeframe rules reject invalid market data', async () => {
  const q = await loadQuality();
  const ticker = q.parseBookTicker(makeTicker('BTCUSDT'), 'BTCUSDT');
  const book = q.parseOrderBook(makeBook());
  assert.equal(ticker.askPrice, 100.04);
  assert.equal(book.bids.length, 5);
  assert.throws(() => q.parseBookTicker({ ...makeTicker('BTCUSDT'), askQty: '0' }, 'BTCUSDT'), /BOOK_TICKER_INVALID/);
  assert.throws(() => q.parseOrderBook({ ...makeBook(), bids: [...makeBook().bids].reverse() }), /ORDER_BOOK_UNSORTED/);
  assert.equal(q.validateSpreadAndDepth(ticker, book, OPTS).ok, true);
  assert.equal(q.validateSpreadAndDepth({ ...ticker, askPrice: 105 }, book, OPTS).reason, 'SPREAD_TOO_WIDE');
  assert.equal(q.validateSpreadAndDepth(ticker, book, { ...OPTS, minBookLiquidityUsd: 50_000_000 }).reason, 'LIQUIDITY_TOO_LOW');

  const series = Object.fromEntries(TIMEFRAMES.map((tf) => [tf, makeCandles(q.QUALITY_TIMEFRAME_MS[tf])]));
  assert.equal(q.checkCrossTimeframeConsistency(series, NOW, OPTS).ok, true);
  const missing = { ...series }; delete missing.W1;
  assert.ok(q.checkCrossTimeframeConsistency(missing, NOW, OPTS).reasons.includes('CROSS_TIMEFRAME_MISSING'));
  const dispersed = { ...series, D1: makeCandles(INTERVALS.D1, { close: 500 }) };
  assert.ok(q.checkCrossTimeframeConsistency(dispersed, NOW, OPTS).reasons.includes('CROSS_TIMEFRAME_DISPERSION'));
  assert.throws(() => q.assertCrossTimeframeConsistency(dispersed, NOW, OPTS), /CROSS_TIMEFRAME_DISPERSION/);
});

test('universe gate passes clean data for all symbols and six timeframes', async () => {
  const q = await loadQuality();
  const gated = q.applyQualityGate(makeUniverse(), OPTS);
  assert.equal(gated.quality.ok, true, JSON.stringify(gated.errors));
  assert.equal(gated.quality.checkedSymbols, 2);
  assert.equal(gated.quality.checkedTimeframeSeries, 12);
  assert.equal(gated.symbols.BTCUSDT.quality.ok, true);
  assert.equal(gated.symbols.BTCUSDT.candlesByTimeframe.W1.length, 6);
  assert.ok(gated.symbols.BTCUSDT.ticker);
  assert.ok(gated.symbols.BTCUSDT.orderBook);
});

test('universe gate drops bad symbol data before it reaches Quant while keeping peers', async () => {
  const q = await loadQuality();
  const universe = makeUniverse();
  const bad = [...universe.symbols.ETHUSDT.candlesByTimeframe.W1];
  bad[2] = bad[1];
  universe.symbols.ETHUSDT.candlesByTimeframe.W1 = bad;
  const gated = q.applyQualityGate(universe, OPTS);

  assert.equal(gated.quality.ok, false);
  assert.ok(gated.errors.some((entry) => entry.includes('ETHUSDT:W1:KLINE_DUPLICATE')), JSON.stringify(gated.errors));
  assert.equal(gated.symbols.ETHUSDT.quality.ok, false);
  assert.deepEqual(gated.symbols.ETHUSDT.candlesByTimeframe.W1, []);
  assert.equal(gated.symbols.ETHUSDT.ticker, null);
  assert.equal(gated.symbols.ETHUSDT.orderBook, null);
  assert.equal(gated.symbols.ETHUSDT.lastPrice, 0);
  assert.equal(gated.symbols.BTCUSDT.quality.ok, true);
  assert.equal(gated.symbols.BTCUSDT.candlesByTimeframe.W1.length, 6);

  // Paper/engine hanya boleh melihat snapshot yang sudah digate.
  const executor = (await loadFeeder()).PaperExecutionEngine;
  assert.equal(typeof executor, 'function');
  assert.ok(Object.values(gated.symbols).every((item) => item.lastPrice === 0 || item.lastPrice > 0));
});

test('universe gate rejects stale data across all symbols when freshness fails', async () => {
  const q = await loadQuality();
  const universe = makeUniverse();
  for (const symbol of Object.values(universe.symbols)) {
    symbol.candlesByTimeframe.M5 = makeRows(INTERVALS.M5, { nowRef: NOW - INTERVALS.M5 * 5 });
  }
  const gated = q.applyQualityGate(universe, OPTS);
  assert.equal(gated.quality.ok, false);
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    assert.ok(gated.symbols[symbol].quality.reasons.includes('KLINE_DATA_LATE'));
    assert.deepEqual(gated.symbols[symbol].candlesByTimeframe.M5, []);
    assert.equal(gated.symbols[symbol].ticker, null);
  }
});

test('feeder publishes a quality-gated snapshot with all six timeframes using mocked public REST', async () => {
  const [feeder] = await Promise.all([loadFeeder(), loadQuality()]);
  const originalFetch = globalThis.fetch;
  const seen = [];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    seen.push(url.pathname);
    if (url.pathname === '/fapi/v1/klines') {
      const intervalMs = INTERVALS[url.searchParams.get('interval')];
      if (!intervalMs) throw new Error('INTERVAL_UNMAPPED:' + url.searchParams.get('interval'));
      const limit = Number(url.searchParams.get('limit'));
      const nowRef = Date.now();
      return json(Array.from({ length: limit }, (_, i) => {
        const openTime = nowRef - (limit - i) * intervalMs - 1000;
        return [openTime, '100', '102', '99', '101', '12', openTime + intervalMs - 1];
      }));
    }
    if (url.pathname === '/fapi/v1/ticker/bookTicker') return json(makeTicker('BTCUSDT'));
    if (url.pathname === '/fapi/v1/depth') return json(makeBook());
    throw new Error('UNEXPECTED_PATH:' + url.pathname);
  };
  let instance;
  try {
    instance = new feeder.BinanceFuturesFeeder({
      baseUrls: ['https://example.invalid'],
      proxyBase: null,
      symbols: ['BTCUSDT'],
      timeframes: TIMEFRAMES,
      klineLimit: 6,
      maxConcurrency: 6,
    });
    instance.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const gated = instance.getGatedSnapshot();
    assert.equal(gated.quality.ok, true, JSON.stringify(gated.errors));
    assert.equal(gated.symbols.BTCUSDT.candlesByTimeframe.W1.length, 6);
    assert.equal(gated.symbols.BTCUSDT.quality.ok, true);
    assert.ok(seen.includes('/fapi/v1/klines'));
    assert.ok(seen.includes('/fapi/v1/depth'));
    assert.ok(seen.includes('/fapi/v1/ticker/bookTicker'));
    assert.ok(!seen.some((entry) => entry.includes('orders') || entry.includes('withdraw')));
  } finally {
    if (instance) instance.stop();
    globalThis.fetch = originalFetch;
  }
});

test('W1 is accepted end-to-end by chat parsing, runtime validation and Quant agent', () => {
  const quantRequest = read('supabase/functions/nexus-chat/quant-request.mjs');
  const runtime = read('supabase/functions/nexus-agent-runtime/index.ts');
  const chat = read('supabase/functions/nexus-chat/index.ts');
  const agent = read('supabase/functions/nexus-quant-agent/index.ts');
  const safety = read('supabase/functions/nexus-quant-agent/signal.js');
  assert.match(quantRequest, /M5\|M15\|M30\|H1\|H4\|D1\|W1/);
  assert.match(quantRequest, /weekly\|mingguan/);
  assert.match(runtime, /"D1", "W1"/);
  assert.match(chat, /"D1","W1"/);
  assert.match(agent, /QUALITY_TIMEFRAMES/);
  assert.match(agent, /checkCrossTimeframeConsistency/);
  assert.match(safety, /orders_created: false/);
  assert.match(safety, /live_trading: false/);
  assert.match(safety, /withdrawal: false/);
});
