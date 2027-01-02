/**
 * Bounded, deterministic public futures data fetch + candle validation.
 *
 * Shared by the Deno Edge function and Node regression tests. Public REST data
 * only: no credentials, no signed request, no order or withdrawal path.
 * Retry budgets stay strictly below the caller's timeout so a recoverable
 * upstream slowdown is not turned into a dead-letter by the worker.
 */

import type { BookTicker, Candle, OrderBook } from "./quantEngine.ts";

export const FUTURES_MAX_RETRIES = 2;
export const FUTURES_ATTEMPT_TIMEOUT_MS = 8000;
export const FUTURES_MAX_BACKOFF_MS = 2000;
export const FUTURES_429_RETRY_AFTER_CAP_MS = 3000;
export const MAX_FUTURES_FETCH_BUDGET_MS =
  (FUTURES_MAX_RETRIES + 1) * FUTURES_ATTEMPT_TIMEOUT_MS +
  FUTURES_MAX_RETRIES * Math.max(FUTURES_MAX_BACKOFF_MS, FUTURES_429_RETRY_AFTER_CAP_MS);

export const KNOWN_FUTURES_ERRORS = new Set([
  "PUBLIC_MARKET_DATA_UNAVAILABLE",
  "PUBLIC_MARKET_DATA_TIMEOUT",
  "PUBLIC_MARKET_DATA_EMPTY",
  "KLINE_SCHEMA_INVALID",
  "KLINE_VALUE_INVALID",
  "INSUFFICIENT_CLOSED_CANDLES",
  "KLINE_INTERVAL_GAP",
  "BOOK_TICKER_INVALID",
  "ORDER_BOOK_INVALID",
]);

export function isKnownFuturesError(code: string): boolean {
  return KNOWN_FUTURES_ERRORS.has(code) || /^PUBLIC_MARKET_DATA_HTTP_[45]\d{2}$/.test(code);
}

export type FetchDeps = {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  log?: (...args: unknown[]) => void;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response: Response, attempt: number): number {
  const raw = response.headers.get("retry-after");
  const seconds = raw === null ? Number.NaN : Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(FUTURES_429_RETRY_AFTER_CAP_MS, Math.max(250, Math.floor(seconds * 1000)));
  }
  return Math.min(FUTURES_MAX_BACKOFF_MS, 250 * 2 ** attempt);
}

/** Bounded retry with capped backoff; failures are logged by reason code only. */
export async function fetchJson(url: string, endpoint: string, deps: FetchDeps = {}): Promise<unknown> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;
  const log = deps.log ?? console.error;
  for (let attempt = 0; attempt <= FUTURES_MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(FUTURES_ATTEMPT_TIMEOUT_MS),
      });
      if (response.status === 429 || response.status >= 500) {
        log("QUANT_FUTURES_FETCH_RETRY", endpoint, "HTTP_" + response.status, "attempt=" + attempt);
        if (attempt === FUTURES_MAX_RETRIES) break;
        await sleepImpl(retryDelayMs(response, attempt));
        continue;
      }
      if (!response.ok) throw new Error("PUBLIC_MARKET_DATA_HTTP_" + response.status);
      const payload = await response.json();
      if (payload === null || payload === undefined) throw new Error("PUBLIC_MARKET_DATA_EMPTY");
      return payload;
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      const code = (error instanceof Error ? error.message : "")
        || (name === "TimeoutError" || name === "AbortError" ? "PUBLIC_MARKET_DATA_TIMEOUT" : "PUBLIC_MARKET_DATA_UNAVAILABLE");
      if (attempt === FUTURES_MAX_RETRIES) {
        const sanitized = isKnownFuturesError(code) || /^PUBLIC_MARKET_DATA_HTTP_[45]\d{2}$/.test(code)
          ? code : "PUBLIC_MARKET_DATA_UNAVAILABLE";
        log("QUANT_FUTURES_FETCH_FAIL", endpoint, sanitized);
        throw new Error(name === "TimeoutError" || name === "AbortError" ? "PUBLIC_MARKET_DATA_TIMEOUT" : sanitized);
      }
      await sleepImpl(Math.min(FUTURES_MAX_BACKOFF_MS, 250 * 2 ** attempt));
    }
  }
  throw new Error("PUBLIC_MARKET_DATA_UNAVAILABLE");
}

export function parseCandles(payload: unknown, intervalMs: number, now: number, maxCandles = 250): Candle[] {
  if (!Array.isArray(payload)) throw new Error("KLINE_SCHEMA_INVALID");
  const result: Candle[] = [];
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 7) throw new Error("KLINE_SCHEMA_INVALID");
    const openTime = Number(row[0]), open = Number(row[1]), high = Number(row[2]);
    const low = Number(row[3]), close = Number(row[4]), volume = Number(row[5]), closeTime = Number(row[6]);
    if (![openTime, open, high, low, close, volume, closeTime].every(Number.isFinite)
      || openTime <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)) throw new Error("KLINE_VALUE_INVALID");
    if (closeTime < now && closeTime >= openTime + intervalMs - 1) result.push({ openTime, open, high, low, close, volume });
  }
  if (result.length < 120) throw new Error("INSUFFICIENT_CLOSED_CANDLES");
  for (let i = 1; i < result.length; i += 1) {
    if (result[i]!.openTime - result[i - 1]!.openTime !== intervalMs) throw new Error("KLINE_INTERVAL_GAP");
  }
  return result.slice(-maxCandles);
}

export function parseTicker(payload: unknown, symbol: string): BookTicker {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("BOOK_TICKER_INVALID");
  const row = payload as Record<string, unknown>;
  const bidPrice = Number(row.bidPrice), bidQty = Number(row.bidQty), askPrice = Number(row.askPrice), askQty = Number(row.askQty);
  if (![bidPrice, bidQty, askPrice, askQty].every(Number.isFinite) || bidPrice <= 0 || askPrice <= 0
    || bidQty < 0 || askQty < 0 || askPrice < bidPrice) throw new Error("BOOK_TICKER_INVALID");
  return { symbol, bidPrice, bidQty, askPrice, askQty };
}

export function parseOrderBook(payload: unknown): OrderBook {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("ORDER_BOOK_INVALID");
  const row = payload as Record<string, unknown>;
  const parseSide = (side: unknown) => {
    if (!Array.isArray(side) || side.length < 5) throw new Error("ORDER_BOOK_INVALID");
    return side.slice(0, 100).map((level) => {
      if (!Array.isArray(level) || level.length < 2) throw new Error("ORDER_BOOK_INVALID");
      const price = Number(level[0]), qty = Number(level[1]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty < 0) throw new Error("ORDER_BOOK_INVALID");
      return { price, qty };
    });
  };
  return { bids: parseSide(row.bids), asks: parseSide(row.asks) };
}
