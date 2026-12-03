/**
 * quote-at-trade pairing — pure, research-only adapter.
 *
 * Binance USDM aggTrade prints carry the exchange event time (`T`). Depth and
 * bookTicker snapshots must carry their own exchange event time (`E`); the
 * local receive time is kept separately for freshness checks only. This module
 * never fabricates a quote: a trade without a strictly preceding, provenance-
 * checked quote is rejected with an explicit reason.
 *
 * It does not fetch data, does not place orders and is not wired to any live
 * execution path. Historical quote streams are still required before Effective
 * / Realized Spread can become a production formula input.
 */

export interface QuoteObservation {
  readonly symbol: string;
  readonly source: string;
  /** Exchange event time (ms), e.g. Binance depth/bookTicker `E`. */
  readonly exchangeTime: number;
  /** Local receive time (ms); cannot replace exchange time in a point-in-time join. */
  readonly receivedAt: number;
  readonly provenanceRef: string;
  readonly bid: number;
  readonly ask: number;
  readonly bidQuantity?: number | undefined;
  readonly askQuantity?: number | undefined;
}

export interface TradeObservation {
  readonly symbol: string;
  readonly source: string;
  readonly id: number;
  /** Exchange event time (ms), e.g. Binance aggTrade `T`. */
  readonly timestamp: number;
  readonly price: number;
  /** Binance `isBuyerMaker`: true means the aggressor was a seller. */
  readonly isBuyerMaker: boolean;
  readonly provenanceRef: string;
}

export interface QuoteTradePair {
  readonly tradeId: number;
  readonly symbol: string;
  readonly source: string;
  readonly tradeTime: number;
  readonly quoteTime: number;
  readonly quoteAgeMs: number;
  readonly aggressor: 'BUY' | 'SELL';
  readonly mid: number;
  readonly effectiveSpread: number;
  readonly effectiveSpreadBps: number;
  /** Null when no verified later quote exists; never forward-filled. */
  readonly realizedSpread: number | null;
  readonly realizedSpreadBps: number | null;
  readonly realizedQuoteTime: number | null;
  readonly quoteProvenanceRef: string;
  readonly tradeProvenanceRef: string;
}

export interface PairingRejection {
  readonly tradeId: number | null;
  readonly reason: string;
}

export interface PairingResult {
  readonly pairs: readonly QuoteTradePair[];
  readonly rejected: readonly PairingRejection[];
}

export interface PairingOptions {
  /** Maximum accepted age of the preceding quote; default 60_000 ms. */
  readonly maxQuoteAgeMs?: number | undefined;
  /** Future trade tolerance against `now`; default 5_000 ms. */
  readonly maxTradeFutureMs?: number | undefined;
  /** Forward quote window for realized spread; default 60_000 ms. */
  readonly maxQuoteForwardMs?: number | undefined;
  readonly now?: number | undefined;
}

const DEFAULT_MAX_QUOTE_AGE_MS = 60_000;
const DEFAULT_MAX_TRADE_FUTURE_MS = 5_000;
const DEFAULT_MAX_QUOTE_FORWARD_MS = 60_000;

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function positiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validTrade(trade: TradeObservation, now: number, futureMs: number): boolean {
  return nonEmpty(trade.symbol) && nonEmpty(trade.source) && nonEmpty(trade.provenanceRef)
    && Number.isInteger(trade.id) && trade.id > 0
    && Number.isFinite(trade.timestamp) && trade.timestamp <= now + futureMs
    && positiveFinite(trade.price) && typeof trade.isBuyerMaker === 'boolean';
}

function validQuote(quote: QuoteObservation, futureMs: number): boolean {
  if (!nonEmpty(quote.symbol) || !nonEmpty(quote.source) || !nonEmpty(quote.provenanceRef)) return false;
  if (!Number.isFinite(quote.exchangeTime) || !Number.isFinite(quote.receivedAt)) return false;
  if (quote.receivedAt < quote.exchangeTime - futureMs) return false;
  if (!positiveFinite(quote.bid) || !positiveFinite(quote.ask) || !(quote.ask > quote.bid)) return false;
  if (quote.bidQuantity !== undefined && !(quote.bidQuantity >= 0)) return false;
  if (quote.askQuantity !== undefined && !(quote.askQuantity >= 0)) return false;
  return true;
}

/**
 * Join each trade with the nearest strictly preceding verified quote.
 * Rejections are returned explicitly; no synthetic quote or zero spread is
 * ever substituted for missing or stale data.
 */
export function pairTradesWithQuotes(
  trades: readonly TradeObservation[],
  quotes: readonly QuoteObservation[],
  options: PairingOptions = {},
): PairingResult {
  const now = options.now ?? Date.now();
  const maxQuoteAgeMs = options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS;
  const maxTradeFutureMs = options.maxTradeFutureMs ?? DEFAULT_MAX_TRADE_FUTURE_MS;
  const maxQuoteForwardMs = options.maxQuoteForwardMs ?? DEFAULT_MAX_QUOTE_FORWARD_MS;
  if (!Number.isFinite(now) || !(maxQuoteAgeMs >= 0) || !(maxTradeFutureMs >= 0)
      || !(maxQuoteForwardMs >= 0)) {
    return { pairs: [], rejected: [{ tradeId: null, reason: 'INVALID_OPTIONS' }] };
  }

  const orderedQuotes = [...quotes]
    .filter((quote) => validQuote(quote, maxTradeFutureMs))
    .sort((left, right) => left.exchangeTime - right.exchangeTime);
  const uniqueQuotes: QuoteObservation[] = [];
  for (const quote of orderedQuotes) {
    const previous = uniqueQuotes[uniqueQuotes.length - 1];
    if (previous && previous.exchangeTime === quote.exchangeTime) {
      return { pairs: [], rejected: [{ tradeId: null, reason: 'DUPLICATE_QUOTE_TIME' }] };
    }
    uniqueQuotes.push(quote);
  }

  const pairs: QuoteTradePair[] = [];
  const rejected: PairingRejection[] = [];
  const seenTradeIds = new Set<number>();
  const orderedTrades = [...trades].sort((left, right) => (
    left.timestamp - right.timestamp || left.id - right.id
  ));

  for (const trade of orderedTrades) {
    if (!validTrade(trade, now, maxTradeFutureMs)) {
      rejected.push({ tradeId: Number.isInteger(trade.id) ? trade.id : null, reason: 'INVALID_TRADE' });
      continue;
    }
    if (seenTradeIds.has(trade.id)) {
      rejected.push({ tradeId: trade.id, reason: 'DUPLICATE_TRADE_ID' });
      continue;
    }
    seenTradeIds.add(trade.id);

    let quote: QuoteObservation | undefined;
    for (const candidate of uniqueQuotes) {
      if (candidate.exchangeTime > trade.timestamp) break;
      if (candidate.symbol === trade.symbol && candidate.source === trade.source) quote = candidate;
    }
    if (!quote) {
      rejected.push({ tradeId: trade.id, reason: 'QUOTE_MISSING' });
      continue;
    }
    const quoteAgeMs = trade.timestamp - quote.exchangeTime;
    if (quoteAgeMs > maxQuoteAgeMs) {
      rejected.push({ tradeId: trade.id, reason: 'QUOTE_STALE' });
      continue;
    }

    const mid = (quote.bid + quote.ask) / 2;
    const signedDistance = trade.isBuyerMaker ? mid - trade.price : trade.price - mid;
    const effectiveSpread = 2 * signedDistance;
    if (!Number.isFinite(effectiveSpread)) {
      rejected.push({ tradeId: trade.id, reason: 'NON_FINITE_SPREAD' });
      continue;
    }

    let realizedSpread: number | null = null;
    let realizedSpreadBps: number | null = null;
    let realizedQuoteTime: number | null = null;
    const nextQuote = uniqueQuotes.find((candidate) => (
      candidate.exchangeTime > trade.timestamp
      && candidate.exchangeTime - trade.timestamp <= maxQuoteForwardMs
      && candidate.symbol === trade.symbol && candidate.source === trade.source
    ));
    if (nextQuote) {
      const nextMid = (nextQuote.bid + nextQuote.ask) / 2;
      const realizedDistance = trade.isBuyerMaker ? nextMid - trade.price : trade.price - nextMid;
      const candidate = 2 * realizedDistance;
      if (Number.isFinite(candidate) && nextMid > 0) {
        realizedSpread = candidate;
        realizedSpreadBps = (candidate / nextMid) * 10_000;
        realizedQuoteTime = nextQuote.exchangeTime;
      }
    }

    pairs.push({
      tradeId: trade.id,
      symbol: trade.symbol,
      source: trade.source,
      tradeTime: trade.timestamp,
      quoteTime: quote.exchangeTime,
      quoteAgeMs,
      aggressor: trade.isBuyerMaker ? 'SELL' : 'BUY',
      mid,
      effectiveSpread,
      effectiveSpreadBps: (effectiveSpread / mid) * 10_000,
      realizedSpread,
      realizedSpreadBps,
      realizedQuoteTime,
      quoteProvenanceRef: quote.provenanceRef,
      tradeProvenanceRef: trade.provenanceRef,
    });
  }

  return { pairs, rejected };
}
