const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;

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

export function parseClosedCandles(payload, intervalMs, now, { limit = 250, minimum = 120 } = {}) {
  if (!Array.isArray(payload)) throw new Error("KLINE_SCHEMA_INVALID");
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new Error("KLINE_INTERVAL_INVALID");
  const result = [];
  let previousOpenTime = null;
  for (let index = 0; index < payload.length; index += 1) {
    const row = payload[index];
    if (!Array.isArray(row) || row.length < 7) throw new Error("KLINE_SCHEMA_INVALID");
    const [openTime, open, high, low, close, volume, closeTime] = row.slice(0, 7).map(Number);
    if (![openTime, open, high, low, close, volume, closeTime].every(Number.isFinite)
      || !Number.isSafeInteger(openTime) || !Number.isSafeInteger(closeTime)
      || openTime <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)
      || closeTime !== openTime + intervalMs - 1) throw new Error("KLINE_VALUE_INVALID");
    if (previousOpenTime !== null) {
      if (openTime === previousOpenTime) throw new Error("KLINE_DUPLICATE");
      if (openTime < previousOpenTime) throw new Error("KLINE_OUT_OF_ORDER");
      if (openTime - previousOpenTime !== intervalMs) throw new Error("KLINE_INTERVAL_GAP");
    }
    previousOpenTime = openTime;
    if (openTime > now + 30_000) throw new Error("KLINE_FUTURE_CANDLE");
    if (closeTime >= now) {
      if (index !== payload.length - 1) throw new Error("KLINE_UNCLOSED_INTERNAL");
      continue;
    }
    result.push({ openTime, open, high, low, close, volume });
  }
  if (result.length < minimum) throw new Error("INSUFFICIENT_CLOSED_CANDLES");
  const latest = result[result.length - 1];
  const dataAgeMs = latest ? now - (latest.openTime + intervalMs) : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(dataAgeMs) || dataAgeMs < -30_000 || dataAgeMs > intervalMs * 2) {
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

export function parseOrderBook(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || !Number.isSafeInteger(Number(payload.lastUpdateId)) || Number(payload.lastUpdateId) < 0) {
    throw new Error("ORDER_BOOK_INVALID");
  }
  const parseSide = (side, descending) => {
    if (!Array.isArray(side) || side.length < 5) throw new Error("ORDER_BOOK_INVALID");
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
