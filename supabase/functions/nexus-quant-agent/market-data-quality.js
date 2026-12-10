/**
 * HAMBATAN 9 — Kualitas Data Pasar (NEXUS Quant Agent ingress).
 *
 * Fail-closed: setiap pelanggaran melempar reason code eksplisit sehingga
 * data buruk ditolak SEBELUM masuk ke Quant Engine. Tidak ada order,
 * withdrawal, kunci privat, atau perubahan runtime control.
 */
const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;

export const QUALITY_TIMEFRAMES = ["M5", "M15", "H1", "H4", "D1", "W1"];
export const QUALITY_TIMEFRAME_MS = Object.freeze({
  M5: 300_000, M15: 900_000, M30: 1_800_000, H1: 3_600_000,
  H4: 14_400_000, D1: 86_400_000, W1: 604_800_000,
});

export const QUALITY_REASONS = Object.freeze({
  EXCHANGE_INFO_INVALID: "EXCHANGE_INFO_INVALID",
  SYMBOL_NOT_ALLOWED: "SYMBOL_NOT_ALLOWED",
  SYMBOL_METADATA_DUPLICATE: "SYMBOL_METADATA_DUPLICATE",
  SYMBOL_NOT_LISTED: "SYMBOL_NOT_LISTED",
  SYMBOL_NOT_ACTIVE_USDT_PERPETUAL: "SYMBOL_NOT_ACTIVE_USDT_PERPETUAL",
  KLINE_SCHEMA_INVALID: "KLINE_SCHEMA_INVALID",
  KLINE_EMPTY: "KLINE_EMPTY",
  KLINE_VALUE_INVALID: "KLINE_VALUE_INVALID",
  KLINE_VOLUME_INVALID: "KLINE_VOLUME_INVALID",
  KLINE_DUPLICATE: "KLINE_DUPLICATE",
  KLINE_OUT_OF_ORDER: "KLINE_OUT_OF_ORDER",
  KLINE_INTERVAL_GAP: "KLINE_INTERVAL_GAP",
  KLINE_FUTURE_CANDLE: "KLINE_FUTURE_CANDLE",
  KLINE_UNCLOSED_INTERNAL: "KLINE_UNCLOSED_INTERNAL",
  KLINE_PRICE_ANOMALY: "KLINE_PRICE_ANOMALY",
  KLINE_VOLUME_ANOMALY: "KLINE_VOLUME_ANOMALY",
  INSUFFICIENT_CLOSED_CANDLES: "INSUFFICIENT_CLOSED_CANDLES",
  KLINE_DATA_LATE: "KLINE_DATA_LATE",
  KLINE_INTERVAL_INVALID: "KLINE_INTERVAL_INVALID",
  BOOK_TICKER_INVALID: "BOOK_TICKER_INVALID",
  ORDER_BOOK_INVALID: "ORDER_BOOK_INVALID",
  ORDER_BOOK_UNSORTED: "ORDER_BOOK_UNSORTED",
  ORDER_BOOK_CROSSED: "ORDER_BOOK_CROSSED",
  BOOK_DATA_MISSING: "BOOK_DATA_MISSING",
  SPREAD_TOO_WIDE: "SPREAD_TOO_WIDE",
  LIQUIDITY_TOO_LOW: "LIQUIDITY_TOO_LOW",
  CROSS_TIMEFRAME_MISSING: "CROSS_TIMEFRAME_MISSING",
  CROSS_TIMEFRAME_STALE: "CROSS_TIMEFRAME_STALE",
  CROSS_TIMEFRAME_DISPERSION: "CROSS_TIMEFRAME_DISPERSION",
});

export const KNOWN_QUALITY_REASONS = new Set(Object.values(QUALITY_REASONS));

const DEFAULT_OPTIONS = Object.freeze({
  minimum: 120,
  limit: 250,
  maxDataAgeIntervals: 2,
  clockSkewMs: 30_000,
  maxCloseJumpPct: 0.5,
  maxVolumeSpikeRatio: 50,
  volumeLookback: 20,
  maxSpreadBps: 10,
  minBookLiquidityUsd: 250_000,
  depthLevels: 5,
  maxCrossTimeframeDispersion: 0.75,
});
const optionsOf = (patch = {}) => ({ ...DEFAULT_OPTIONS, ...patch });

function median(values) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

export function assertActiveUsdtPerpetual(exchangeInfo, symbol) {
  if (!exchangeInfo || !Array.isArray(exchangeInfo.symbols)) throw new Error("EXCHANGE_INFO_INVALID");
  if (!SYMBOL_PATTERN.test(symbol)) throw new Error("SYMBOL_NOT_ALLOWED");
  const matches = exchangeInfo.symbols.filter((item) => item && item.symbol === symbol);
  if (matches.length !== 1) throw new Error(matches.length ? "SYMBOL_METADATA_DUPLICATE" : "SYMBOL_NOT_LISTED");
  const item = matches[0];
  if (item.status !== "TRADING" || item.contractType !== "PERPETUAL"
    || item.quoteAsset !== "USDT" || item.marginAsset !== "USDT") {
    throw new Error("SYMBOL_NOT_ACTIVE_USDT_PERPETUAL");
  }
  return { symbol, status: item.status, contractType: item.contractType, quoteAsset: item.quoteAsset };
}

/**
 * Candle kosong/duplikat/terurut/gap/nilai/umur/anomali harga-volume.
 * Mengembalikan array candle tertutup; opsi `minimum` bisa diturunkan untuk
 * pemeriksaan lintas timeframe yang hanya butuh bar terakhir.
 */
export function parseClosedCandles(payload, intervalMs, now, patch = {}) {
  const options = optionsOf(patch);
  const limit = options.limit ?? options.candleLimit ?? 250;
  if (!Array.isArray(payload)) throw new Error("KLINE_SCHEMA_INVALID");
  if (payload.length === 0) throw new Error("KLINE_EMPTY");
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new Error("KLINE_INTERVAL_INVALID");
  if (!Number.isFinite(now) || now <= 0) throw new Error("KLINE_VALUE_INVALID");
  const result = [];
  const volumes = [];
  let previousOpenTime = null;
  let previousClose = null;
  for (let index = 0; index < payload.length; index += 1) {
    const row = payload[index];
    if (!Array.isArray(row) || row.length < 7) throw new Error("KLINE_SCHEMA_INVALID");
    const [openTime, open, high, low, close, volume, closeTime] = row.slice(0, 7).map(Number);
    if (![openTime, open, high, low, close, volume, closeTime].every(Number.isFinite)
      || !Number.isSafeInteger(openTime) || !Number.isSafeInteger(closeTime)
      || openTime <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)
      || closeTime !== openTime + intervalMs - 1) throw new Error("KLINE_VALUE_INVALID");
    if (volume <= 0) throw new Error("KLINE_VOLUME_INVALID");
    if (previousOpenTime !== null) {
      if (openTime === previousOpenTime) throw new Error("KLINE_DUPLICATE");
      if (openTime < previousOpenTime) throw new Error("KLINE_OUT_OF_ORDER");
      if (openTime - previousOpenTime !== intervalMs) throw new Error("KLINE_INTERVAL_GAP");
      if (previousClose !== null && previousClose > 0
        && Math.abs(close - previousClose) / previousClose > options.maxCloseJumpPct) {
        throw new Error("KLINE_PRICE_ANOMALY");
      }
      if (volumes.length >= options.volumeLookback) {
        const reference = median(volumes.slice(-options.volumeLookback));
        if (Number.isFinite(reference) && reference > 0 && volume > reference * options.maxVolumeSpikeRatio) {
          throw new Error("KLINE_VOLUME_ANOMALY");
        }
      }
    }
    previousOpenTime = openTime;
    if (openTime > now + options.clockSkewMs) throw new Error("KLINE_FUTURE_CANDLE");
    if (closeTime >= now) {
      if (index !== payload.length - 1) throw new Error("KLINE_UNCLOSED_INTERNAL");
      continue;
    }
    result.push({ openTime, open, high, low, close, volume });
    volumes.push(volume);
    previousClose = close;
  }
  if (result.length < options.minimum) throw new Error("INSUFFICIENT_CLOSED_CANDLES");
  const latest = result[result.length - 1];
  const dataAgeMs = latest ? now - (latest.openTime + intervalMs) : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(dataAgeMs) || dataAgeMs < -options.clockSkewMs || dataAgeMs > intervalMs * options.maxDataAgeIntervals) {
    throw new Error("KLINE_DATA_LATE");
  }
  return result.slice(-limit);
}

export function parseBookTicker(payload, symbol) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.symbol !== symbol) {
    throw new Error("BOOK_TICKER_INVALID");
  }
  const bidPrice = Number(payload.bidPrice), bidQty = Number(payload.bidQty);
  const askPrice = Number(payload.askPrice), askQty = Number(payload.askQty);
  if (![bidPrice, bidQty, askPrice, askQty].every(Number.isFinite)
    || bidPrice <= 0 || askPrice <= bidPrice || bidQty <= 0 || askQty <= 0) {
    throw new Error("BOOK_TICKER_INVALID");
  }
  return { symbol, bidPrice, bidQty, askPrice, askQty };
}

export function parseOrderBook(payload, patch = {}) {
  const options = optionsOf(patch);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || !Number.isSafeInteger(Number(payload.lastUpdateId)) || Number(payload.lastUpdateId) < 0) {
    throw new Error("ORDER_BOOK_INVALID");
  }
  const parseSide = (side, descending) => {
    if (!Array.isArray(side) || side.length < options.depthLevels) throw new Error("ORDER_BOOK_INVALID");
    const levels = side.slice(0, 100).map((level) => {
      if (!Array.isArray(level) || level.length < 2) throw new Error("ORDER_BOOK_INVALID");
      const price = Number(level[0]), qty = Number(level[1]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) {
        throw new Error("ORDER_BOOK_INVALID");
      }
      return { price, qty };
    });
    for (let i = 1; i < levels.length; i += 1) {
      if (descending ? levels[i - 1].price < levels[i].price : levels[i - 1].price > levels[i].price) {
        throw new Error("ORDER_BOOK_UNSORTED");
      }
    }
    return levels;
  };
  const bids = parseSide(payload.bids, true), asks = parseSide(payload.asks, false);
  if (bids[0].price >= asks[0].price) throw new Error("ORDER_BOOK_CROSSED");
  return { bids, asks, lastUpdateId: Number(payload.lastUpdateId) };
}

/** Spread/depth mengikuti ambang engine; tidak pernah dilonggarkan. */
export function validateSpreadAndDepth(ticker, orderBook, patch = {}) {
  const options = optionsOf(patch);
  if (!ticker || !orderBook) {
    return { ok: false, reason: "BOOK_DATA_MISSING", spreadBps: null, depthUsd: 0 };
  }
  const mid = (ticker.bidPrice + ticker.askPrice) / 2;
  const spreadBps = mid > 0 ? ((ticker.askPrice - ticker.bidPrice) / mid) * 10_000 : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(spreadBps) || spreadBps > options.maxSpreadBps) {
    return { ok: false, reason: "SPREAD_TOO_WIDE", spreadBps, depthUsd: 0 };
  }
  let depthUsd = 0;
  for (const level of orderBook.bids) depthUsd += level.price * level.qty;
  for (const level of orderBook.asks) depthUsd += level.price * level.qty;
  if (!Number.isFinite(depthUsd) || depthUsd < options.minBookLiquidityUsd) {
    return { ok: false, reason: "LIQUIDITY_TOO_LOW", spreadBps, depthUsd };
  }
  return { ok: true, reason: null, spreadBps, depthUsd };
}

/** Konsistensi enam timeframe: kelengkapan, closed, freshness, dan dispersion close. */
export function checkCrossTimeframeConsistency(seriesByTimeframe, now, patch = {}) {
  const options = optionsOf(patch);
  const closes = {};
  const reasons = [];
  for (const timeframe of QUALITY_TIMEFRAMES) {
    const series = seriesByTimeframe?.[timeframe];
    const intervalMs = QUALITY_TIMEFRAME_MS[timeframe];
    if (!Array.isArray(series) || series.length === 0) {
      reasons.push("CROSS_TIMEFRAME_MISSING");
      continue;
    }
    const latest = series[series.length - 1];
    if (!(latest.close > 0) || !Number.isFinite(latest.close)) {
      reasons.push("KLINE_VALUE_INVALID");
      continue;
    }
    const age = now - (latest.openTime + intervalMs);
    if (!Number.isFinite(age) || latest.openTime > now || age > intervalMs * options.maxDataAgeIntervals) {
      reasons.push("CROSS_TIMEFRAME_STALE");
      continue;
    }
    closes[timeframe] = latest.close;
  }
  const values = Object.values(closes);
  let dispersion = null;
  if (values.length === QUALITY_TIMEFRAMES.length) {
    const reference = median(values);
    dispersion = reference > 0 ? (Math.max(...values) - Math.min(...values)) / reference : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(dispersion) || dispersion > options.maxCrossTimeframeDispersion) {
      reasons.push("CROSS_TIMEFRAME_DISPERSION");
    }
  }
  return { ok: reasons.length === 0, reasons, closes, dispersion };
}

export function assertCrossTimeframeConsistency(seriesByTimeframe, now, patch = {}) {
  const report = checkCrossTimeframeConsistency(seriesByTimeframe, now, patch);
  if (!report.ok) throw new Error(report.reasons[0] ?? "CROSS_TIMEFRAME_MISSING");
  return report;
}
