import test from "node:test";
import assert from "node:assert/strict";
import {
  assertActiveUsdtPerpetual, parseClosedCandles, parseBookTicker, parseOrderBook,
  checkCrossTimeframeConsistency, assertCrossTimeframeConsistency,
  validateSpreadAndDepth, QUALITY_TIMEFRAMES, QUALITY_TIMEFRAME_MS, KNOWN_QUALITY_REASONS,
} from "../supabase/functions/nexus-quant-agent/market-data-quality.js";

const interval = 300_000;
const now = 1_800_000_000_000;
function rows(count = 120, intervalMs = interval, close = 101, volume = 12) {
  const start = now - count * intervalMs - 1;
  return Array.from({ length: count }, (_, i) => {
    const openTime = start + i * intervalMs;
    return [openTime, "100", "102", "99", String(close), String(volume), openTime + intervalMs - 1];
  });
}
const active = { symbols: [{
  symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL",
  quoteAsset: "USDT", marginAsset: "USDT"
}] };
const ticker = { symbol: "BTCUSDT", bidPrice: "99.96", bidQty: "3000", askPrice: "100.04", askQty: "3000" };
const book = {
  lastUpdateId: 7,
  bids: [["99.96", "3000"], ["99.9", "3000"], ["99.8", "3000"], ["99.7", "3000"], ["99.6", "3000"]],
  asks: [["100.04", "3000"], ["100.1", "3000"], ["100.2", "3000"], ["100.3", "3000"], ["100.4", "3000"]],
};

test("accepts only active USDT perpetual symbols", () => {
  assert.equal(assertActiveUsdtPerpetual(active, "BTCUSDT").status, "TRADING");
  assert.throws(() => assertActiveUsdtPerpetual(active, "DELISTUSDT"), /SYMBOL_NOT_LISTED/);
  assert.throws(() => assertActiveUsdtPerpetual(active, "BTC"), /SYMBOL_NOT_ALLOWED/);
  assert.throws(() => assertActiveUsdtPerpetual(null, "BTCUSDT"), /EXCHANGE_INFO_INVALID/);
  assert.throws(() => assertActiveUsdtPerpetual({ symbols: [{ ...active.symbols[0], status: "BREAK" }] }, "BTCUSDT"), /SYMBOL_NOT_ACTIVE/);
  assert.throws(() => assertActiveUsdtPerpetual({ symbols: [active.symbols[0], active.symbols[0]] }, "BTCUSDT"), /METADATA_DUPLICATE/);
  assert.throws(() => assertActiveUsdtPerpetual({ symbols: [{ ...active.symbols[0], contractType: "SPOT" }] }, "BTCUSDT"), /SYMBOL_NOT_ACTIVE_USDT_PERPETUAL/);
  assert.throws(() => assertActiveUsdtPerpetual({ symbols: [{ ...active.symbols[0], quoteAsset: "BUSD" }] }, "BTCUSDT"), /SYMBOL_NOT_ACTIVE_USDT_PERPETUAL/);
});

test("accepts ordered, closed, contiguous OHLCV candles", () => {
  assert.equal(parseClosedCandles(rows(), interval, now).length, 120);
});

test("rejects duplicate, out-of-order, missing, malformed and late candles", () => {
  const duplicate = rows(); duplicate[50] = duplicate[49];
  assert.throws(() => parseClosedCandles(duplicate, interval, now), /KLINE_DUPLICATE/);
  const unordered = rows().reverse();
  assert.throws(() => parseClosedCandles(unordered, interval, now), /KLINE_OUT_OF_ORDER/);
  const gap = rows(); gap.splice(50, 1);
  assert.throws(() => parseClosedCandles(gap, interval, now), /KLINE_INTERVAL_GAP/);
  const invalid = rows(); invalid[50][4] = "NaN";
  assert.throws(() => parseClosedCandles(invalid, interval, now), /KLINE_VALUE_INVALID/);
  assert.throws(() => parseClosedCandles(rows(), interval, now + interval * 3), /KLINE_DATA_LATE/);
});

test("rejects empty, zero-volume, price-anomalous and volume-anomalous candles", () => {
  assert.throws(() => parseClosedCandles([], interval, now), /KLINE_EMPTY/);
  assert.throws(() => parseClosedCandles(null, interval, now), /KLINE_SCHEMA_INVALID/);
  const zeroVolume = rows(); zeroVolume[10][5] = "0";
  assert.throws(() => parseClosedCandles(zeroVolume, interval, now), /KLINE_VOLUME_INVALID/);
  const priceSpike = rows(); priceSpike[60][2] = "181"; priceSpike[60][3] = "98"; priceSpike[60][4] = "180";
  assert.throws(() => parseClosedCandles(priceSpike, interval, now), /KLINE_PRICE_ANOMALY/);
  const volumeSpike = rows(30); volumeSpike[25][5] = "100000";
  assert.throws(() => parseClosedCandles(volumeSpike, interval, now), /KLINE_VOLUME_ANOMALY/);
});

test("drops a final still-open candle while retaining only closed history", () => {
  const input = rows();
  const openTime = input.at(-1)[0] + interval;
  input.push([openTime, "100", "102", "99", "101", "12", openTime + interval - 1]);
  assert.equal(parseClosedCandles(input, interval, now).length, 120);
});

test("validates ticker and sorted, non-crossed order book", () => {
  assert.equal(parseBookTicker(ticker, "BTCUSDT").askPrice, 100.04);
  assert.throws(() => parseBookTicker({ ...ticker, symbol: "ETHUSDT" }, "BTCUSDT"), /BOOK_TICKER_INVALID/);
  assert.throws(() => parseBookTicker({ ...ticker, bidPrice: "101", askPrice: "100" }, "BTCUSDT"), /BOOK_TICKER_INVALID/);
  assert.throws(() => parseBookTicker({ ...ticker, askQty: "0" }, "BTCUSDT"), /BOOK_TICKER_INVALID/);
  assert.equal(parseOrderBook(book).bids.length, 5);
  assert.throws(() => parseOrderBook({ ...book, bids: [...book.bids].reverse() }), /ORDER_BOOK_UNSORTED/);
  assert.throws(() => parseOrderBook({ ...book, asks: [["99", "2"], ...book.asks.slice(1)] }), /ORDER_BOOK_CROSSED/);
  assert.throws(() => parseOrderBook({ ...book, bids: book.bids.slice(0, 4) }), /ORDER_BOOK_INVALID/);
  assert.throws(() => parseOrderBook({ ...book, lastUpdateId: -1 }), /ORDER_BOOK_INVALID/);
});

test("enforces engine spread and depth thresholds without loosening them", () => {
  const ok = validateSpreadAndDepth(parseBookTicker(ticker, "BTCUSDT"), parseOrderBook(book));
  assert.equal(ok.ok, true);
  assert.ok(ok.spreadBps <= 10);
  assert.ok(ok.depthUsd >= 250_000);
  const wide = validateSpreadAndDepth({ ...ticker, askPrice: "105" }, parseOrderBook(book));
  assert.equal(wide.reason, "SPREAD_TOO_WIDE");
  const shallow = validateSpreadAndDepth(parseBookTicker(ticker, "BTCUSDT"), parseOrderBook(book), { minBookLiquidityUsd: 50_000_000 });
  assert.equal(shallow.reason, "LIQUIDITY_TOO_LOW");
  assert.equal(validateSpreadAndDepth(null, null).reason, "BOOK_DATA_MISSING");
});

test("six timeframes are registered with exact Binance intervals", () => {
  assert.deepEqual(QUALITY_TIMEFRAMES, ["M5", "M15", "H1", "H4", "D1", "W1"]);
  assert.equal(QUALITY_TIMEFRAME_MS.W1, 604_800_000);
  assert.equal(QUALITY_TIMEFRAME_MS.M5, 300_000);
  for (const code of ["KLINE_EMPTY", "KLINE_VOLUME_INVALID", "KLINE_PRICE_ANOMALY", "KLINE_VOLUME_ANOMALY", "CROSS_TIMEFRAME_STALE", "CROSS_TIMEFRAME_DISPERSION"]) {
    assert.equal(KNOWN_QUALITY_REASONS.has(code), true, code);
  }
});

function crossSeries(intervalMs, close = 101) {
  return rows(2, intervalMs, close).map((row) => ({
    openTime: row[0], open: 100, high: 102, low: 99, close, volume: 12,
  }));
}

test("cross-timeframe guard passes six valid closed series and flags missing, stale and dispersed data", () => {
  const series = Object.fromEntries(QUALITY_TIMEFRAMES.map((tf) => [tf, crossSeries(QUALITY_TIMEFRAME_MS[tf])]));
  const good = checkCrossTimeframeConsistency(series, now);
  assert.equal(good.ok, true);
  assert.equal(good.dispersion, 0);
  assert.equal(assertCrossTimeframeConsistency(series, now).ok, true);

  const missing = { ...series }; delete missing.W1;
  assert.ok(checkCrossTimeframeConsistency(missing, now).reasons.includes("CROSS_TIMEFRAME_MISSING"));

  const oldM15Open = now - 5 * QUALITY_TIMEFRAME_MS.M15;
  const staleRow = { openTime: oldM15Open, open: 100, high: 102, low: 99, close: 101, volume: 12 };
  const stale = { ...series, M15: [staleRow] };
  assert.ok(checkCrossTimeframeConsistency(stale, now).reasons.includes("CROSS_TIMEFRAME_STALE"));

  const dispersed = { ...series, D1: crossSeries(QUALITY_TIMEFRAME_MS.D1, 500) };
  assert.ok(checkCrossTimeframeConsistency(dispersed, now).reasons.includes("CROSS_TIMEFRAME_DISPERSION"));
  assert.throws(() => assertCrossTimeframeConsistency(dispersed, now), /CROSS_TIMEFRAME_DISPERSION/);
});

test("rejects duplicate and late candles on every supported timeframe", () => {
  for (const tf of QUALITY_TIMEFRAMES) {
    const intervalMs = QUALITY_TIMEFRAME_MS[tf];
    const duplicate = rows(3, intervalMs); duplicate[1] = duplicate[0];
    assert.throws(() => parseClosedCandles(duplicate, intervalMs, now, { minimum: 1, limit: 2 }), /KLINE_DUPLICATE/, tf);
    assert.throws(() => parseClosedCandles(rows(3, intervalMs), intervalMs, now + intervalMs * 3, { minimum: 1, limit: 2 }), /KLINE_DATA_LATE/, tf);
  }
});
