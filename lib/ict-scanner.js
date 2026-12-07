'use strict';

const BASE = 'https://fapi.binance.com';
const TIMEFRAMES = Object.freeze({
  '5m': { interval: '5m', cacheMs: 90_000 },
  '15m': { interval: '15m', cacheMs: 180_000 },
  '1h': { interval: '1h', cacheMs: 300_000 },
  '4h': { interval: '4h', cacheMs: 900_000 },
  '1d': { interval: '1d', cacheMs: 3_600_000 },
  '1w': { interval: '1w', cacheMs: 14_400_000 }
});
const DEFAULT_TIMEFRAMES = Object.freeze(Object.keys(TIMEFRAMES));
const DEFAULT_LIMIT = 80;
const MAX_LIMIT = 100;
const MIN_QUOTE_VOLUME = 1_000_000;
const CACHE_LIMIT = 3000;

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseCandles(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    openTime: number(row[0]), open: number(row[1]), high: number(row[2]),
    low: number(row[3]), close: number(row[4]), volume: number(row[5]),
    closeTime: number(row[6])
  })).filter((candle) =>
    candle.openTime > 0 && candle.high >= candle.low && candle.close > 0 &&
    candle.closeTime > 0 && candle.closeTime < now
  );
}

function averageTrueRange(candles, period = 14) {
  if (candles.length < 2) return 0;
  const ranges = candles.slice(-period).map((candle, index, rows) => {
    const previous = candles[candles.length - rows.length + index - 1];
    return Math.max(candle.high - candle.low,
      previous ? Math.abs(candle.high - previous.close) : 0,
      previous ? Math.abs(candle.low - previous.close) : 0);
  });
  return ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
}

function findPivots(candles, left = 2, right = 2) {
  const highs = [], lows = [];
  for (let i = left; i < candles.length - right; i += 1) {
    const candle = candles[i];
    const window = candles.slice(i - left, i + right + 1);
    if (window.every((item, index) => index === left || candle.high > item.high)) {
      highs.push({ index: i, price: candle.high, time: candle.openTime });
    }
    if (window.every((item, index) => index === left || candle.low < item.low)) {
      lows.push({ index: i, price: candle.low, time: candle.openTime });
    }
  }
  return { highs, lows };
}

function findFairValueGap(candles, direction, lookback = 30) {
  const start = Math.max(2, candles.length - lookback);
  for (let i = candles.length - 1; i >= start; i -= 1) {
    const first = candles[i - 2], third = candles[i];
    if (direction === 'BULLISH' && third.low > first.high) {
      const lower = first.high, upper = third.low;
      // Any return into the gap starts mitigation; requiring a full fill (lower edge)
      // would incorrectly keep partially traded bullish FVGs marked as untouched.
      const mitigated = candles.slice(i + 1).some((item) => item.low <= upper);
      if (!mitigated) return { type: 'FVG', direction, lower, upper, formedAt: third.openTime };
    }
    if (direction === 'BEARISH' && third.high < first.low) {
      const lower = third.high, upper = first.low;
      // Any return into the gap starts mitigation; requiring a full fill (upper edge)
      // would incorrectly keep partially traded bearish FVGs marked as untouched.
      const mitigated = candles.slice(i + 1).some((item) => item.high >= lower);
      if (!mitigated) return { type: 'FVG', direction, lower, upper, formedAt: third.openTime };
    }
  }
  return null;
}

function findOrderBlock(candles, direction, atr) {
  if (!atr || candles.length < 8) return null;
  const recent = candles.slice(-12);
  for (let i = recent.length - 1; i >= 2; i -= 1) {
    const impulse = recent[i];
    const body = Math.abs(impulse.close - impulse.open);
    const aligned = direction === 'BULLISH' ? impulse.close > impulse.open : impulse.close < impulse.open;
    if (!aligned || body < atr * 1.15) continue;
    for (let j = i - 1; j >= Math.max(0, i - 5); j -= 1) {
      const candidate = recent[j];
      const opposite = direction === 'BULLISH' ? candidate.close < candidate.open : candidate.close > candidate.open;
      if (!opposite) continue;
      return {
        type: 'ORDER_BLOCK', direction,
        lower: candidate.low, upper: candidate.high, formedAt: candidate.openTime
      };
    }
  }
  return null;
}

function analyzeIct(symbol, timeframe, rawCandles, now = Date.now()) {
  const candles = parseCandles(rawCandles, now);
  if (candles.length < 35) return null;
  const current = candles[candles.length - 1];
  const prior = candles[candles.length - 2];
  const atr = averageTrueRange(candles);
  if (!atr) return null;
  const { highs, lows } = findPivots(candles);
  const lastHigh = highs.filter((pivot) => pivot.index < candles.length - 2).at(-1);
  const lastLow = lows.filter((pivot) => pivot.index < candles.length - 2).at(-1);
  const bullishSweep = Boolean(lastLow && current.low < lastLow.price && current.close > lastLow.price);
  const bearishSweep = Boolean(lastHigh && current.high > lastHigh.price && current.close < lastHigh.price);
  const bullishBos = Boolean(lastHigh && current.close > lastHigh.price && prior.close <= lastHigh.price);
  const bearishBos = Boolean(lastLow && current.close < lastLow.price && prior.close >= lastLow.price);
  const bullishFvg = findFairValueGap(candles, 'BULLISH');
  const bearishFvg = findFairValueGap(candles, 'BEARISH');
  const bullishOb = findOrderBlock(candles, 'BULLISH', atr);
  const bearishOb = findOrderBlock(candles, 'BEARISH', atr);
  const range = candles.slice(-50);
  const rangeHigh = Math.max(...range.map((item) => item.high));
  const rangeLow = Math.min(...range.map((item) => item.low));
  const equilibrium = (rangeHigh + rangeLow) / 2;
  const discount = current.close < equilibrium;
  const premium = current.close > equilibrium;
  const rangeSize = rangeHigh - rangeLow;
  const retracement = rangeSize ? (rangeHigh - current.close) / rangeSize : 0.5;
  const bullishOte = retracement >= 0.62 && retracement <= 0.79;
  const bearishOte = retracement <= 0.38 && retracement >= 0.21;

  const bullishParts = [
    ['LIQUIDITY_SWEEP', bullishSweep, 25],
    ['BULLISH_BOS', bullishBos, 20],
    ['BULLISH_FVG', Boolean(bullishFvg), 20],
    ['BULLISH_ORDER_BLOCK', Boolean(bullishOb), 15],
    ['DISCOUNT', discount, 10],
    ['BULLISH_OTE', bullishOte, 10]
  ];
  const bearishParts = [
    ['LIQUIDITY_SWEEP', bearishSweep, 25],
    ['BEARISH_BOS', bearishBos, 20],
    ['BEARISH_FVG', Boolean(bearishFvg), 20],
    ['BEARISH_ORDER_BLOCK', Boolean(bearishOb), 15],
    ['PREMIUM', premium, 10],
    ['BEARISH_OTE', bearishOte, 10]
  ];
  const sum = (parts) => parts.reduce((total, part) => total + (part[1] ? part[2] : 0), 0);
  const bullishScore = sum(bullishParts), bearishScore = sum(bearishParts);
  if (Math.max(bullishScore, bearishScore) < 35 || bullishScore === bearishScore) return null;
  const direction = bullishScore > bearishScore ? 'BULLISH' : 'BEARISH';
  const score = Math.max(bullishScore, bearishScore);
  const parts = direction === 'BULLISH' ? bullishParts : bearishParts;
  const fvg = direction === 'BULLISH' ? bullishFvg : bearishFvg;
  const orderBlock = direction === 'BULLISH' ? bullishOb : bearishOb;
  const sweepLevel = direction === 'BULLISH' ? lastLow?.price : lastHigh?.price;
  const bosLevel = direction === 'BULLISH' ? lastHigh?.price : lastLow?.price;
  const directionalStructure = direction === 'BULLISH'
    ? bullishSweep || bullishBos
    : bearishSweep || bearishBos;
  const confirmed = score >= 70 && directionalStructure && Boolean(fvg);
  const zone = fvg || orderBlock;
  return {
    symbol, timeframe, direction, score,
    status: confirmed ? 'CONFIRMED' : score >= 50 ? 'DEVELOPING' : 'WATCH',
    price: current.close, changePct: prior.close ? ((current.close / prior.close) - 1) * 100 : 0,
    setupTypes: parts.filter((part) => part[1]).map((part) => part[0]),
    levels: {
      liquidity: sweepLevel || null, structure: bosLevel || null,
      equilibrium, rangeHigh, rangeLow, atr,
      zone: zone ? { type: zone.type, lower: zone.lower, upper: zone.upper } : null,
      invalidation: direction === 'BULLISH' ? lastLow?.price || null : lastHigh?.price || null
    },
    candleTime: current.openTime,
    candleCloseTime: current.closeTime,
    note: confirmed ? 'Konfluensi ICT memenuhi kriteria internal; tetap tunggu validasi risiko.' :
      'Setup berkembang; belum memenuhi seluruh syarat konfirmasi.'
  };
}

function createIctScannerService({
  fetchImpl = globalThis.fetch, now = Date.now, concurrency = 4,
  minQuoteVolume = MIN_QUOTE_VOLUME, defaultLimit = DEFAULT_LIMIT
} = {}) {
  const cache = new Map();
  let scanPromise = null;
  let scanPromiseKey = null;
  let scanCache = null;

  async function requestJson(path, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(BASE + path, {
        headers: { accept: 'application/json' }, signal: controller.signal, redirect: 'error'
      });
      if (!response.ok) {
        const error = new Error('BINANCE_FUTURES_HTTP_' + response.status);
        error.code = 'BINANCE_FUTURES_HTTP_' + response.status;
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } catch (error) {
      if (error.code) throw error;
      const wrapped = new Error(error.name === 'AbortError' ? 'BINANCE_FUTURES_TIMEOUT' : 'BINANCE_FUTURES_NETWORK_ERROR');
      wrapped.code = wrapped.message;
      throw wrapped;
    } finally {
      clearTimeout(timer);
    }
  }

  async function cached(key, ttl, load) {
    const current = cache.get(key), timestamp = now();
    if (current && current.expiresAt > timestamp) return current.value;
    const value = await load();
    cache.set(key, { value, expiresAt: timestamp + ttl });
    if (cache.size > CACHE_LIMIT) {
      for (const [candidate, entry] of cache) if (entry.expiresAt <= timestamp) cache.delete(candidate);
      while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    }
    return value;
  }

  async function universe(limit) {
    const [exchangeInfo, tickers] = await Promise.all([
      cached('exchange-info', 1_800_000, () => requestJson('/fapi/v1/exchangeInfo')),
      cached('ticker-24h', 60_000, () => requestJson('/fapi/v1/ticker/24hr'))
    ]);
    if (!Array.isArray(exchangeInfo.symbols) || !Array.isArray(tickers)) {
      const error = new Error('BINANCE_FUTURES_INVALID_UNIVERSE');
      error.code = error.message;
      throw error;
    }
    const bySymbol = new Map(tickers.map((ticker) => [ticker.symbol, ticker]));
    return exchangeInfo.symbols
      .filter((item) => item.status === 'TRADING' && item.contractType === 'PERPETUAL' &&
        item.quoteAsset === 'USDT' && /^[A-Z0-9]{2,20}USDT$/.test(item.symbol))
      .map((item) => ({ symbol: item.symbol, ticker: bySymbol.get(item.symbol) }))
      .filter((item) => item.ticker && number(item.ticker.quoteVolume) >= minQuoteVolume)
      .sort((a, b) => number(b.ticker.quoteVolume) - number(a.ticker.quoteVolume))
      .slice(0, limit)
      .map((item) => ({
        symbol: item.symbol, quoteVolume24h: number(item.ticker.quoteVolume),
        price: number(item.ticker.lastPrice), changePct24h: number(item.ticker.priceChangePercent)
      }));
  }

  async function mapLimit(items, worker, shouldContinue = () => true) {
    const results = new Array(items.length);
    let cursor = 0;
    const count = Math.min(Math.max(1, concurrency), items.length);
    await Promise.all(Array.from({ length: count }, async () => {
      while (cursor < items.length && shouldContinue()) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    }));
    return results;
  }

  async function scan({ limit = defaultLimit, timeframes = DEFAULT_TIMEFRAMES } = {}) {
    const safeLimit = Math.max(10, Math.min(MAX_LIMIT, Math.floor(number(limit) || defaultLimit)));
    const safeTimeframes = [...new Set(timeframes)].filter((timeframe) => TIMEFRAMES[timeframe]);
    if (!safeTimeframes.length) {
      const error = new Error('INVALID_ICT_TIMEFRAME');
      error.code = error.message;
      error.status = 400;
      throw error;
    }
    const cacheKey = safeLimit + ':' + safeTimeframes.join(',');
    if (scanCache && scanCache.key === cacheKey && scanCache.expiresAt > now()) return scanCache.value;
    if (scanPromise) {
      if (scanPromiseKey === cacheKey) return scanPromise;
      const error = new Error('ICT_SCANNER_BUSY');
      error.code = error.message;
      error.status = 429;
      throw error;
    }

    scanPromiseKey = cacheKey;
    scanPromise = (async () => {
      const symbols = await universe(safeLimit);
      const jobs = symbols.flatMap((item) => safeTimeframes.map((timeframe) => ({ item, timeframe })));
      let errors = 0;
      let upstreamRateLimited = false;
      const rows = await mapLimit(jobs, async ({ item, timeframe }) => {
        const key = 'klines:' + item.symbol + ':' + timeframe;
        try {
          const candles = await cached(key, TIMEFRAMES[timeframe].cacheMs, () =>
            requestJson('/fapi/v1/klines?symbol=' + item.symbol + '&interval=' + timeframe + '&limit=120'));
          const result = analyzeIct(item.symbol, timeframe, candles, now());
          return result ? { ...result, quoteVolume24h: item.quoteVolume24h } : null;
        } catch (error) {
          errors += 1;
          if (error.status === 429 || error.status === 418) upstreamRateLimited = true;
          return null;
        }
      }, () => !upstreamRateLimited);
      if (upstreamRateLimited) {
        const error = new Error('BINANCE_FUTURES_HTTP_429');
        error.code = error.message;
        error.status = 429;
        throw error;
      }
      const byTimeframe = {};
      for (const timeframe of safeTimeframes) {
        const signals = rows.filter((row) => row && row.timeframe === timeframe)
          .sort((a, b) => b.score - a.score || b.quoteVolume24h - a.quoteVolume24h);
        byTimeframe[timeframe] = { signals, scanned: symbols.length, found: signals.length };
      }
      const result = {
        status: 'success', source: 'Binance USDⓈ-M Futures public market data',
        updatedAt: new Date(now()).toISOString(),
        universe: { scanned: symbols.length, limit: safeLimit, minQuoteVolume24h: minQuoteVolume },
        timeframes: byTimeframe, errors,
        methodology: 'Swing structure (2-left/2-right), liquidity sweeps, BOS, 3-candle FVG, displacement order blocks, premium/discount and OTE. Rule-based ICT-style heuristics; not a certified ICT signal.'
      };
      scanCache = { key: cacheKey, value: result, expiresAt: now() + 90_000 };
      return result;
    })().finally(() => { scanPromise = null; scanPromiseKey = null; });
    return scanPromise;
  }

  return { scan };
}

module.exports = {
  TIMEFRAMES, DEFAULT_TIMEFRAMES, DEFAULT_LIMIT, MAX_LIMIT,
  parseCandles, averageTrueRange, findPivots, findFairValueGap, analyzeIct,
  createIctScannerService
};
