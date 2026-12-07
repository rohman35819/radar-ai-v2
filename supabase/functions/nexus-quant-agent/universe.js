const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;

/**
 * Build a bounded Binance USDⓈ-M USDT perpetual universe from public exchange
 * metadata and 24h ticker data. This is a pure selector: it never places orders.
 */
/** @param {{ exchangeInfo: { symbols: any[] }, tickers: any[], maxSymbols?: number, offset?: number, minQuoteVolumeUsd?: number, excludeSymbols?: string[] }} options */
export function selectUsdmPerpetualUniverse({
  exchangeInfo,
  tickers,
  maxSymbols = 50,
  offset = 0,
  minQuoteVolumeUsd = 5_000_000,
  excludeSymbols = [],
}) {
  if (!exchangeInfo || !Array.isArray(exchangeInfo.symbols)) {
    throw new Error("BINANCE_EXCHANGE_INFO_INVALID");
  }
  if (!Array.isArray(tickers)) throw new Error("BINANCE_24H_TICKER_INVALID");
  if (!Number.isInteger(maxSymbols) || maxSymbols < 1 || maxSymbols > 50) {
    throw new Error("UNIVERSE_LIMIT_INVALID");
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new Error("UNIVERSE_OFFSET_INVALID");
  }
  if (!Number.isFinite(minQuoteVolumeUsd) || minQuoteVolumeUsd < 0) {
    throw new Error("UNIVERSE_VOLUME_FLOOR_INVALID");
  }

  const excluded = new Set(excludeSymbols.map((symbol) => String(symbol).toUpperCase()));
  const eligible = new Set();
  for (const item of exchangeInfo.symbols) {
    if (!item || typeof item !== "object") continue;
    const symbol = typeof item.symbol === "string" ? item.symbol.toUpperCase() : "";
    if (!SYMBOL_PATTERN.test(symbol) || item.status !== "TRADING"
      || item.contractType !== "PERPETUAL" || item.quoteAsset !== "USDT"
      || item.marginAsset !== "USDT" || excluded.has(symbol)) continue;
    eligible.add(symbol);
  }

  const bySymbol = new Map();
  for (const ticker of tickers) {
    if (!ticker || typeof ticker !== "object") continue;
    const symbol = typeof ticker.symbol === "string" ? ticker.symbol.toUpperCase() : "";
    if (!eligible.has(symbol)) continue;
    const quoteVolumeUsd = Number(ticker.quoteVolume);
    if (!Number.isFinite(quoteVolumeUsd) || quoteVolumeUsd < minQuoteVolumeUsd) continue;
    const existing = bySymbol.get(symbol);
    if (!existing || quoteVolumeUsd > existing.quoteVolumeUsd) {
      bySymbol.set(symbol, { symbol, quoteVolumeUsd });
    }
  }

  return [...bySymbol.values()]
    .sort((a, b) => b.quoteVolumeUsd - a.quoteVolumeUsd || a.symbol.localeCompare(b.symbol))
    .slice(offset, offset + maxSymbols);
}
