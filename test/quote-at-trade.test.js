'use strict';

// Synthetic, clearly labelled fixtures only. No real exchange capture is
// claimed; these values test the pure pairing contract and hand math.
const test = require('node:test');
const assert = require('node:assert/strict');

const { pairTradesWithQuotes } = require('../src/quant/quote-at-trade.ts');

const SOURCE = 'binance-usdm-synthetic';
const SYMBOL = 'BTCUSDT';

function quote(exchangeTime, bid, ask, overrides = {}) {
  return {
    symbol: SYMBOL,
    source: SOURCE,
    exchangeTime,
    receivedAt: exchangeTime + 1,
    provenanceRef: `quote-${exchangeTime}`,
    bid,
    ask,
    ...overrides,
  };
}

function trade(id, timestamp, price, isBuyerMaker, overrides = {}) {
  return {
    symbol: SYMBOL,
    source: SOURCE,
    id,
    timestamp,
    price,
    isBuyerMaker,
    provenanceRef: `trade-${id}`,
    ...overrides,
  };
}

const QUOTES = [
  quote(1000, 100, 100.10),
  quote(5000, 100.20, 100.30),
  quote(12000, 100.40, 100.50),
];

test('pairs each trade with the nearest strictly preceding verified quote', () => {
  const { pairs, rejected } = pairTradesWithQuotes(
    [trade(2, 6000, 100.10, true), trade(1, 2000, 100.20, false)],
    [...QUOTES].reverse(),
    { now: 62000 },
  );
  assert.deepEqual(rejected, []);
  assert.equal(pairs.length, 2);
  const buy = pairs.find((pair) => pair.tradeId === 1);
  const sell = pairs.find((pair) => pair.tradeId === 2);
  assert.equal(buy.aggressor, 'BUY');
  assert.equal(buy.quoteTime, 1000, 'must not use the later quote at 5000 (look-ahead)');
  assert.equal(buy.quoteAgeMs, 1000);
  assert.ok(Math.abs(buy.mid - 100.05) < 1e-12);
  assert.ok(Math.abs(buy.effectiveSpread - 0.30) < 1e-12);
  assert.ok(Math.abs(buy.effectiveSpreadBps - (0.30 / 100.05) * 10_000) < 1e-9);
  assert.equal(buy.realizedQuoteTime, 5000);
  assert.ok(Math.abs(buy.realizedSpread - (-0.10)) < 1e-12);
  assert.equal(sell.aggressor, 'SELL');
  assert.equal(sell.quoteTime, 5000);
  assert.ok(Math.abs(sell.effectiveSpread - 0.30) < 1e-12);
  assert.ok(Math.abs(sell.realizedSpread - 0.70) < 1e-12);
  assert.ok(pairs.every((pair) => pair.quoteProvenanceRef.startsWith('quote-')
    && pair.tradeProvenanceRef.startsWith('trade-')));
});

test('missing later quote yields null realized spread, never a forward-filled value', () => {
  const { pairs } = pairTradesWithQuotes(
    [trade(3, 7000, 100.10, false)], QUOTES, { now: 8000, maxQuoteForwardMs: 1000 },
  );
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].realizedSpread, null);
  assert.equal(pairs[0].realizedSpreadBps, null);
  assert.equal(pairs[0].realizedQuoteTime, null);
  assert.ok(Number.isFinite(pairs[0].effectiveSpread));
});

test('stale, future, duplicate and missing-quote trades are rejected explicitly', () => {
  const trades = [
    trade(4, 62_000, 100.1, false),
    trade(5, 70_000, 100.1, false),
    trade(1, 2000, 100.2, false),
    trade(1, 3000, 100.2, false),
    trade(6, 500, 100.1, false),
    trade(7, 2000, Number.NaN, false),
  ];
  const { rejected } = pairTradesWithQuotes(trades, QUOTES, { now: 62_000, maxQuoteAgeMs: 1000 });
  const reasons = Object.fromEntries(rejected.map((item) => [item.tradeId, item.reason]));
  assert.equal(reasons[4], 'QUOTE_STALE');
  assert.equal(reasons[5], 'INVALID_TRADE', 'future trade must fail against now');
  assert.equal(reasons[1], 'DUPLICATE_TRADE_ID');
  assert.equal(reasons[6], 'QUOTE_MISSING', 'no quote precedes the trade');
  assert.equal(reasons[7], 'INVALID_TRADE');
});

test('crossed, unprovenanced, mismatched and duplicate quotes are rejected without fabrication', () => {
  const crossed = pairTradesWithQuotes(
    [trade(1, 2000, 100.2, false)],
    [quote(1000, 101, 100)],
    { now: 8000 },
  );
  assert.deepEqual(crossed.rejected.map((item) => item.reason), ['QUOTE_MISSING']);

  const noProvenance = pairTradesWithQuotes(
    [trade(1, 2000, 100.2, false)],
    [quote(1000, 100, 100.1, { provenanceRef: '' })],
    { now: 8000 },
  );
  assert.deepEqual(noProvenance.rejected.map((item) => item.reason), ['QUOTE_MISSING']);

  const wrongSymbol = pairTradesWithQuotes(
    [trade(1, 2000, 100.2, false)],
    [quote(1000, 100, 100.1, { symbol: 'ETHUSDT' })],
    { now: 8000 },
  );
  assert.deepEqual(wrongSymbol.rejected.map((item) => item.reason), ['QUOTE_MISSING']);

  const duplicateTime = pairTradesWithQuotes([], [QUOTES[0], QUOTES[0]], { now: 8000 });
  assert.deepEqual(duplicateTime.rejected, [{ tradeId: null, reason: 'DUPLICATE_QUOTE_TIME' }]);
  assert.deepEqual(duplicateTime.pairs, []);
});

test('pairing is deterministic and contains no random or order path', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const source = readFileSync(join(__dirname, '..', 'src', 'quant', 'quote-at-trade.ts'), 'utf8');
  assert.doesNotMatch(source, /Math\.random/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /placeOrder|sendOrder|withdraw\s*\(|live_trading\s*=\s*true/, 'adapter must not contain an execution path');
  const first = pairTradesWithQuotes([trade(1, 2000, 100.2, false)], QUOTES, { now: 8000 });
  const second = pairTradesWithQuotes([trade(1, 2000, 100.2, false)], QUOTES, { now: 8000 });
  assert.deepEqual(first, second);
});
