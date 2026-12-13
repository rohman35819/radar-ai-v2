/**
 * Public market-data price source for the paper Position Manager.
 *
 * READ-ONLY. Uses the unauthenticated Binance public REST endpoint only.
 * No API key, no secret, no signed request, no order endpoint, no websocket
 * private stream. A failure returns null so the manager records a reason and
 * leaves the position untouched.
 */
import type { PmPriceSource, PmTick } from './contracts.mts';

export interface PmFetchLike {
  (url: string, init?: { readonly signal?: AbortSignal }): Promise<{
    readonly ok: boolean;
    readonly status: number;
    json(): Promise<unknown>;
  }>;
}

const SYMBOL = /^[A-Z0-9]{5,20}$/;

export class BinancePublicPriceSource implements PmPriceSource {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetcher: PmFetchLike;
  private readonly now: () => number;

  constructor(options: {
    readonly baseUrl?: string;
    readonly timeoutMs?: number;
    readonly fetcher?: PmFetchLike;
    readonly now?: () => number;
  } = {}) {
    const base = (options.baseUrl ?? 'https://api.binance.com').replace(/\/+$/, '');
    if (!/^https:\/\//.test(base)) throw new Error('PM_PRICE_SOURCE_NOT_HTTPS');
    this.baseUrl = base;
    this.timeoutMs = options.timeoutMs ?? 8_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 500 || this.timeoutMs > 30_000) {
      throw new Error('PM_PRICE_TIMEOUT_INVALID');
    }
    this.fetcher = options.fetcher ?? (globalThis.fetch as unknown as PmFetchLike);
    if (typeof this.fetcher !== 'function') throw new Error('PM_PRICE_FETCH_UNAVAILABLE');
    this.now = options.now ?? (() => Date.now());
  }

  async price(symbol: string): Promise<PmTick | null> {
    if (typeof symbol !== 'string' || !SYMBOL.test(symbol)) return null;
    const url = `${this.baseUrl}/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`;
    try {
      const response = await this.fetcher(url, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (!response.ok || response.status !== 200) return null;
      const payload = await response.json();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      const row = payload as Record<string, unknown>;
      if (row.symbol !== symbol || typeof row.price !== 'string') return null;
      const price = Number(row.price);
      if (!Number.isFinite(price) || price <= 0) return null;
      return { symbol, price, observed_at_ms: this.now(), source: 'binance-public-ticker-price' };
    } catch {
      return null;
    }
  }
}

/** Deterministic source for regression tests and offline drills. No network. */
export class StaticPriceSource implements PmPriceSource {
  private readonly prices: Readonly<Record<string, number>>;
  private readonly now: () => number;
  private readonly source: string;

  constructor(prices: Readonly<Record<string, number>>, now: () => number = () => Date.now(), source = 'static-fixture') {
    if (!prices || typeof prices !== 'object' || Array.isArray(prices)) throw new Error('PM_PRICE_FIXTURE_INVALID');
    this.prices = { ...prices };
    this.now = now;
    this.source = source;
  }

  async price(symbol: string): Promise<PmTick | null> {
    const value = this.prices[symbol];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
    return { symbol, price: value, observed_at_ms: this.now(), source: this.source };
  }
}
