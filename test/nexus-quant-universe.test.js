'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectUsdmPerpetualUniverse } = require('../supabase/functions/nexus-quant-agent/universe.js');

const exchangeInfo = { symbols: [
  { symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', marginAsset: 'USDT' },
  { symbol: 'ETHUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', marginAsset: 'USDT' },
  { symbol: 'XRPUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', marginAsset: 'USDT' },
  { symbol: 'DOGEUSDT', status: 'BREAK', contractType: 'PERPETUAL', quoteAsset: 'USDT', marginAsset: 'USDT' },
  { symbol: 'BTCUSDC', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDC', marginAsset: 'USDC' },
  { symbol: 'ADAUSDT', status: 'TRADING', contractType: 'CURRENT_QUARTER', quoteAsset: 'USDT', marginAsset: 'USDT' },
] };

test('selects only active USDT-margined perpetual contracts and ranks by quote volume', () => {
  const result = selectUsdmPerpetualUniverse({
    exchangeInfo,
    tickers: [
      { symbol: 'BTCUSDT', quoteVolume: '90000000' },
      { symbol: 'ETHUSDT', quoteVolume: '50000000' },
      { symbol: 'XRPUSDT', quoteVolume: '10000000' },
      { symbol: 'DOGEUSDT', quoteVolume: '80000000' },
      { symbol: 'BTCUSDC', quoteVolume: '70000000' },
      { symbol: 'ADAUSDT', quoteVolume: '60000000' },
    ],
    maxSymbols: 2,
  });
  assert.deepEqual(result.map((item) => item.symbol), ['BTCUSDT', 'ETHUSDT']);
});

test('applies volume floor and exclusion list, and deduplicates tickers', () => {
  const result = selectUsdmPerpetualUniverse({
    exchangeInfo,
    tickers: [
      { symbol: 'BTCUSDT', quoteVolume: '10000000' },
      { symbol: 'BTCUSDT', quoteVolume: '12000000' },
      { symbol: 'ETHUSDT', quoteVolume: '4000000' },
      { symbol: 'XRPUSDT', quoteVolume: '11000000' },
    ],
    minQuoteVolumeUsd: 5000000,
    excludeSymbols: ['XRPUSDT'],
  });
  assert.deepEqual(result, [{ symbol: 'BTCUSDT', quoteVolumeUsd: 12000000 }]);
});

test('uses deterministic symbol ordering for equal volume', () => {
  const result = selectUsdmPerpetualUniverse({
    exchangeInfo,
    tickers: [
      { symbol: 'XRPUSDT', quoteVolume: '9000000' },
      { symbol: 'ETHUSDT', quoteVolume: '9000000' },
    ],
  });
  assert.deepEqual(result.map((item) => item.symbol), ['ETHUSDT', 'XRPUSDT']);
});

test('rejects malformed inputs and unsafe universe limits', () => {
  assert.throws(() => selectUsdmPerpetualUniverse({ exchangeInfo: {}, tickers: [] }), /EXCHANGE_INFO_INVALID/);
  assert.throws(() => selectUsdmPerpetualUniverse({ exchangeInfo, tickers: {} }), /24H_TICKER_INVALID/);
  assert.throws(() => selectUsdmPerpetualUniverse({ exchangeInfo, tickers: [], maxSymbols: 500 }), /LIMIT_INVALID/);
  assert.throws(() => selectUsdmPerpetualUniverse({ exchangeInfo, tickers: [], minQuoteVolumeUsd: -1 }), /VOLUME_FLOOR_INVALID/);
});
