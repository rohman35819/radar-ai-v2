import test from "node:test";
import assert from "node:assert/strict";
import {
  assertActiveUsdtPerpetual, parseClosedCandles, parseBookTicker, parseOrderBook
} from "../supabase/functions/nexus-quant-agent/market-data-quality.js";

const interval = 300_000;
const now = 1_800_000_000_000;
function rows(count = 120) {
  const start = now - count * interval - 1;
  return Array.from({ length: count }, (_, i) => {
    const openTime = start + i * interval;
    return [openTime, "100", "102", "99", "101", "12", openTime + interval - 1];
  });
}
const active = { symbols: [{
  symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL",
  quoteAsset: "USDT", marginAsset: "USDT"
}] };

test("accepts only active USDT perpetual symbols", () => {
  assert.equal(assertActiveUsdtPerpetual(active, "BTCUSDT").status, "TRADING");
  assert.throws(() => assertActiveUsdtPerpetual(active, "DELISTUSDT"), /SYMBOL_NOT_LISTED/);
  assert.throws(() => assertActiveUsdtPerpetual({ symbols: [{ ...active.symbols[0], status: "BREAK" }] }, "BTCUSDT"), /SYMBOL_NOT_ACTIVE/);
  assert.throws(() => assertActiveUsdtPerpetual({ symbols: [active.symbols[0], active.symbols[0]] }, "BTCUSDT"), /METADATA_DUPLICATE/);
});

test("accepts ordered, closed, contiguous OHLCV candles", () => {
  assert.equal(parseClosedCandles(rows(), interval, now).length, 120);
});

test("rejects duplicate, out-of-order, missing, malformed and late candles", () => {
  const duplicate = rows(); duplicate[50] = duplicate[49];
  assert.throws(() => parseClosedCandles(duplicate, interval, now), /KLINE_DUPLICATE/);
  const unordered = rows(); [unordered[49], unordered[50]] = [unordered[50], unordered[49]];
  assert.throws(() => parseClosedCandles(unordered, interval, now), /KLINE_OUT_OF_ORDER/);
  const gap = rows(); gap.splice(50, 1);
  assert.throws(() => parseClosedCandles(gap, interval, now), /KLINE_INTERVAL_GAP/);
  const invalid = rows(); invalid[50][4] = "NaN";
  assert.throws(() => parseClosedCandles(invalid, interval, now), /KLINE_VALUE_INVALID/);
  const late = rows(); late[late.length - 1][0] -= interval * 3; late[late.length - 1][6] -= interval * 3;
  assert.throws(() => parseClosedCandles(late, interval, now), /KLINE_INTERVAL_GAP|KLINE_DATA_LATE/);
});

test("drops only a final still-open candle and rejects an internal open candle", () => {
  const input = rows();
  const openTime = input.at(-1)[0] + interval;
  input.push([openTime, "100", "102", "99", "101", "12", openTime + interval - 1]);
  assert.equal(parseClosedCandles(input, interval, now).length, 120);
  const internal = rows();
  internal[50][6] = now + interval;
  assert.throws(() => parseClosedCandles(internal, interval, now), /KLINE_UNCLOSED_INTERNAL/);
});

test("validates ticker and sorted, non-crossed order book", () => {
  assert.equal(parseBookTicker({ symbol: "BTCUSDT", bidPrice: "100", bidQty: "2", askPrice: "101", askQty: "3" }, "BTCUSDT").askPrice, 101);
  assert.throws(() => parseBookTicker({ symbol: "BTCUSDT", bidPrice: "101", bidQty: "2", askPrice: "100", askQty: "3" }, "BTCUSDT"), /BOOK_TICKER_INVALID/);
  const book = { lastUpdateId: 7, bids: [["100", "2"], ["99", "3"], ["98", "4"], ["97", "5"], ["96", "6"]], asks: [["101", "2"], ["102", "3"], ["103", "4"], ["104", "5"], ["105", "6"]] };
  assert.equal(parseOrderBook(book).bids.length, 5);
  assert.throws(() => parseOrderBook({ ...book, bids: [...book.bids].reverse() }), /ORDER_BOOK_UNSORTED/);
  assert.throws(() => parseOrderBook({ ...book, asks: [["99", "2"], ...book.asks.slice(1)] }), /ORDER_BOOK_CROSSED/);
});
