/**
 * quantFeeder.ts — NEXUS AI (radar-ai-v2)
 *
 * 1) BinanceFuturesFeeder: public USDM-Futures OHLCV + bookTicker + depth.
 *    Fail-closed: data lama dipertahankan saat request gagal, tidak pernah crash.
 *    Tidak ada kunci API, tidak ada endpoint private, tidak ada order.
 * 2) PaperExecutionEngine: simulated isolated-margin futures execution.
 *    SCANNING -> SIGNAL CONFIRMED / ENTRY -> TP or SL -> auto close + PnL log.
 *
 * PAPER ONLY. `liveTrading` selalu false. Tidak ada jaringan di engine eksekusi.
 */
import {
  TIMEFRAME_META,
  TIMEFRAMES,
  clamp,
  computeMicrostructure,
  type BookTicker,
  type Candle,
  type EquityPoint,
  type MicrostructureConfig,
  type OrderBook,
  type OrderBookLevel,
  type OrderBookHistoryPoint,
  type QuantSnapshot,
  type TimeframeId,
  type TradePrint,
  type DerivativesSnapshot,
  type FundingRatePoint,
  type OpenInterestPoint,
  type LongShortRatioPoint,
} from './quantEngine.ts';

// ---------------------------------------------------------------------------
// Feeder types
// ---------------------------------------------------------------------------

export type FeederStatus = 'idle' | 'connecting' | 'live' | 'degraded' | 'offline';

export interface FeederConfig {
  /** Host langsung; kosongkan bila CSP/blokir geo mengharuskan proxy. */
  readonly baseUrls: readonly string[];
  /** Proxy same-origin read-only (fallback saat connect-src menolak host langsung). */
  readonly proxyBase: string | null;
  readonly symbols: readonly string[];
  readonly timeframes: readonly TimeframeId[];
  readonly klineLimit: number;
  readonly klineRefreshMs: number;
  readonly tickerRefreshMs: number;
  readonly tradeRefreshMs: number;
  readonly tradeLimit: number;
  readonly derivativesRefreshMs: number;
  readonly requestTimeoutMs: number;
  readonly maxRetries: number;
  readonly maxConcurrency: number;
}

export const DEFAULT_FEEDER_CONFIG: FeederConfig = {
  baseUrls: ['https://fapi.binance.com'],
  proxyBase: '/api/quant/binance',
  symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT'],
  timeframes: TIMEFRAMES,
  klineLimit: 120,
  klineRefreshMs: 120_000,
  tickerRefreshMs: 20_000,
  tradeRefreshMs: 60_000,
  tradeLimit: 1000,
  derivativesRefreshMs: 60_000,
  requestTimeoutMs: 8_000,
  maxRetries: 0,
  maxConcurrency: 5,
};

export interface SymbolMarketData {
  readonly symbol: string;
  readonly ticker: BookTicker | null;
  readonly orderBook: OrderBook | null;
  readonly orderBookHistory: readonly OrderBookHistoryPoint[];
  readonly trades: readonly TradePrint[];
  readonly derivatives: DerivativesSnapshot;
  readonly candlesByTimeframe: Readonly<Record<TimeframeId, readonly Candle[]>>;
  readonly lastPrice: number;
  readonly updatedAt: number;
}

export interface MarketSnapshot {
  readonly status: FeederStatus;
  readonly symbols: Readonly<Record<string, SymbolMarketData>>;
  readonly errors: readonly string[];
  readonly lastUpdated: number;
}

export type MarketListener = (snapshot: MarketSnapshot) => void;

// ---------------------------------------------------------------------------
// Parsing / safety helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function numeric(value: unknown): number | null {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function safeError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 160);
  return String(error).slice(0, 160);
}

function parseCandles(payload: unknown): Candle[] {
  if (!Array.isArray(payload)) return [];
  const candles: Candle[] = [];
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTime = numeric(row[0]);
    const open = numeric(row[1]);
    const high = numeric(row[2]);
    const low = numeric(row[3]);
    const close = numeric(row[4]);
    const volume = numeric(row[5]);
    if (openTime === null || open === null || high === null || low === null ||
        close === null || volume === null || close <= 0) continue;
    candles.push({ openTime, open, high, low, close, volume });
  }
  return candles;
}


export function parseAggTrades(payload: unknown): TradePrint[] {
  if (!Array.isArray(payload)) return [];
  const trades: TradePrint[] = [];
  const seen = new Set<number>();
  for (const row of payload) {
    if (!isRecord(row)) continue;
    const id = numeric(row.a ?? row.id);
    const timestamp = numeric(row.T ?? row.timestamp);
    const price = numeric(row.p ?? row.price);
    const quantity = numeric(row.q ?? row.qty);
    const isBuyerMaker = typeof row.m === 'boolean' ? row.m
      : typeof row.isBuyerMaker === 'boolean' ? row.isBuyerMaker : null;
    if (id === null || timestamp === null || price === null || quantity === null ||
        isBuyerMaker === null || !(price > 0) || !(quantity > 0) || seen.has(id)) continue;
    seen.add(id);
    trades.push({ id, timestamp, price, quantity, isBuyerMaker });
  }
  return trades.sort((a, b) => a.timestamp - b.timestamp || a.id - b.id);
}



export function parseFundingRates(payload: unknown): FundingRatePoint[] {
  if (!Array.isArray(payload)) return [];
  const points: FundingRatePoint[] = [];
  for (const row of payload) {
    if (!isRecord(row)) continue;
    const timestamp = numeric(row.fundingTime ?? row.timestamp);
    const rate = numeric(row.fundingRate ?? row.rate);
    if (timestamp === null || rate === null) continue;
    points.push({ timestamp, rate });
  }
  return points.sort((a, b) => a.timestamp - b.timestamp);
}

export function parseOpenInterest(payload: unknown): OpenInterestPoint | null {
  if (!isRecord(payload)) return null;
  const timestamp = numeric(payload.time ?? payload.timestamp);
  const value = numeric(payload.openInterest ?? payload.value);
  return timestamp !== null && value !== null && value > 0 ? { timestamp, value } : null;
}

export function parseLongShortRatios(payload: unknown): LongShortRatioPoint[] {
  if (!Array.isArray(payload)) return [];
  const points: LongShortRatioPoint[] = [];
  for (const row of payload) {
    if (!isRecord(row)) continue;
    const timestamp = numeric(row.timestamp ?? row.time);
    const ratio = numeric(row.longShortRatio ?? row.ratio);
    if (timestamp === null || ratio === null || !(ratio > 0)) continue;
    points.push({ timestamp, ratio });
  }
  return points.sort((a, b) => a.timestamp - b.timestamp);
}


function parseBookTicker(payload: unknown, fallbackSymbol: string): BookTicker | null {
  if (!isRecord(payload)) return null;
  const bidPrice = numeric(payload.bidPrice);
  const bidQty = numeric(payload.bidQty);
  const askPrice = numeric(payload.askPrice);
  const askQty = numeric(payload.askQty);
  if (bidPrice === null || bidQty === null || askPrice === null || askQty === null ||
      bidPrice <= 0 || askPrice <= 0) return null;
  const symbol = typeof payload.symbol === 'string' ? payload.symbol : fallbackSymbol;
  return { symbol, bidPrice, bidQty, askPrice, askQty };
}

function parseOrderBook(payload: unknown): OrderBook | null {
  if (!isRecord(payload) || !Array.isArray(payload.bids) || !Array.isArray(payload.asks)) return null;
  const toLevel = (row: unknown): OrderBookLevel | null => {
    if (!Array.isArray(row)) return null;
    const price = numeric(row[0]);
    const qty = numeric(row[1]);
    if (price === null || qty === null || price <= 0 || qty < 0) return null;
    return { price, qty };
  };
  const bids = payload.bids.map(toLevel).filter((level): level is OrderBookLevel => level !== null);
  const asks = payload.asks.map(toLevel).filter((level): level is OrderBookLevel => level !== null);
  return bids.length > 0 && asks.length > 0 ? { bids, asks } : null;
}

function emptyCandles(): Record<TimeframeId, readonly Candle[]> {
  return { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [], W1: [] };
}

function emptySymbol(symbol: string): SymbolMarketData {
  return {
    symbol,
    ticker: null,
    orderBook: null,
    orderBookHistory: [],
    trades: [],
    derivatives: { fundingRates: [], openInterest: [], longShortRatios: [], updatedAt: 0 },
    candlesByTimeframe: emptyCandles(),
    lastPrice: 0,
    updatedAt: 0,
  };
}

function deriveLastPrice(data: SymbolMarketData): number {
  if (data.ticker && data.ticker.bidPrice > 0 && data.ticker.askPrice > 0) {
    return (data.ticker.bidPrice + data.ticker.askPrice) / 2;
  }
  for (const timeframe of TIMEFRAMES) {
    const candles = data.candlesByTimeframe[timeframe];
    const last = candles[candles.length - 1];
    if (last && last.close > 0) return last.close;
  }
  return 0;
}

/** Susun kandidat URL: host langsung dulu, lalu proxy same-origin sebagai fallback. */
export function buildFetchUrls(path: string, config: FeederConfig): string[] {
  try {
    const parsed = new URL(path, 'https://fapi.binance.com');
    if (!parsed.pathname.startsWith('/fapi/v1/') && !parsed.pathname.startsWith('/futures/data/')) return [];
    const urls = config.baseUrls.map(
      (base) => `${base.replace(/\/$/, '')}${parsed.pathname}${parsed.search}`,
    );
    if (config.proxyBase !== null && config.proxyBase !== '') {
      const params = new URLSearchParams(parsed.searchParams);
      params.set('path', parsed.pathname);
      urls.push(`${config.proxyBase.replace(/\/$/, '')}?${params.toString()}`);
    }
    return urls;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Binance public futures feeder
// ---------------------------------------------------------------------------

export class BinanceFuturesFeeder {
  private readonly config: FeederConfig;
  private readonly symbols: Map<string, SymbolMarketData> = new Map();
  private readonly listeners = new Set<MarketListener>();
  private readonly controllers = new Set<AbortController>();
  private readonly errors: string[] = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  private status: FeederStatus = 'idle';
  private started = false;
  private klineRefreshing = false;
  private tickerRefreshing = false;
  private tradeRefreshing = false;
  private derivativesRefreshing = false;
  private lastUpdated = 0;

  public constructor(config: Partial<FeederConfig> = {}) {
    this.config = { ...DEFAULT_FEEDER_CONFIG, ...config };
    for (const symbol of this.config.symbols) this.symbols.set(symbol, emptySymbol(symbol));
  }

  public getConfig(): FeederConfig {
    return this.config;
  }

  public getStatus(): FeederStatus {
    return this.status;
  }

  public getSnapshot(): MarketSnapshot {
    const record: Record<string, SymbolMarketData> = {};
    for (const [symbol, data] of this.symbols) record[symbol] = data;
    return {
      status: this.status,
      symbols: record,
      errors: [...this.errors],
      lastUpdated: this.lastUpdated,
    };
  }

  public subscribe(listener: MarketListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => { this.listeners.delete(listener); };
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.status = 'connecting';
    void this.refreshAll();
    this.timers.push(setInterval(() => { void this.refreshKlines(); }, this.config.klineRefreshMs));
    this.timers.push(setInterval(() => { void this.refreshTickers(); }, this.config.tickerRefreshMs));
    this.timers.push(setInterval(() => { void this.refreshTrades(); }, this.config.tradeRefreshMs));
    this.timers.push(setInterval(() => { void this.refreshDerivatives(); }, this.config.derivativesRefreshMs));
  }

  public stop(): void {
    this.started = false;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.status = 'offline';
    this.publish();
  }

  public async refreshAll(): Promise<void> {
    if (!this.started) return;
    await Promise.all([this.refreshKlines(), this.refreshTickers(), this.refreshTrades(), this.refreshDerivatives()]);
  }

  private async fetchJson(path: string): Promise<unknown> {
    let lastError: Error | null = null;
    const candidates = buildFetchUrls(path, this.config);
    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      for (const url of candidates) {
        const controller = new AbortController();
        this.controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
        try {
          const response = await fetch(url, {
            signal: controller.signal,
            cache: 'no-store',
            headers: { accept: 'application/json' },
          });
          if (!response.ok) throw new Error(`HTTP_${response.status}`);
          const payload: unknown = await response.json();
          return payload;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
        } finally {
          clearTimeout(timer);
          this.controllers.delete(controller);
        }
      }
    }
    throw lastError ?? new Error('FETCH_FAILED');
  }

  private async mapWithConcurrency<T>(
    items: readonly T[],
    limit: number,
    task: (item: T) => Promise<void>,
  ): Promise<void> {
    const workerCount = Math.max(1, Math.min(limit, items.length || 1));
    let cursor = 0;
    const workers = Array.from({ length: workerCount }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        const item = items[index];
        if (item === undefined) break;
        await task(item);
      }
    });
    await Promise.all(workers);
  }

  private pushError(scope: string, error: unknown): void {
    this.errors.push(`${scope}: ${safeError(error)}`);
    if (this.errors.length > 10) this.errors.splice(0, this.errors.length - 10);
  }

  private async refreshKlines(): Promise<void> {
    if (this.klineRefreshing || !this.started) return;
    this.klineRefreshing = true;
    let successes = 0;
    let failures = 0;
    interface KlineJob { readonly symbol: string; readonly timeframe: TimeframeId }
    const jobs: KlineJob[] = [];
    for (const symbol of this.config.symbols) {
      for (const timeframe of this.config.timeframes) jobs.push({ symbol, timeframe });
    }
    await this.mapWithConcurrency(jobs, this.config.maxConcurrency, async (job) => {
      const interval = TIMEFRAME_META[job.timeframe].binanceInterval;
      const path = `/fapi/v1/klines?symbol=${encodeURIComponent(job.symbol)}&interval=${interval}&limit=${Math.floor(this.config.klineLimit)}`;
      try {
        const candles = parseCandles(await this.fetchJson(path));
        if (candles.length === 0) throw new Error('EMPTY_KLINES');
        const previous = this.symbols.get(job.symbol) ?? emptySymbol(job.symbol);
        const candlesByTimeframe: Record<TimeframeId, readonly Candle[]> = {
          ...previous.candlesByTimeframe,
          [job.timeframe]: candles,
        };
        this.symbols.set(job.symbol, {
          ...previous,
          candlesByTimeframe,
          lastPrice: deriveLastPrice({ ...previous, candlesByTimeframe }),
          updatedAt: Date.now(),
        });
        successes += 1;
      } catch (error) {
        failures += 1;
        this.pushError(`klines:${job.symbol}:${job.timeframe}`, error);
      }
    });
    this.klineRefreshing = false;
    this.finishCycle(successes, failures);
  }

  private async refreshTickers(): Promise<void> {
    if (this.tickerRefreshing || !this.started) return;
    this.tickerRefreshing = true;
    let successes = 0;
    let failures = 0;
    await this.mapWithConcurrency(this.config.symbols, this.config.maxConcurrency, async (symbol) => {
      let ticker: BookTicker | null = null;
      let orderBook: OrderBook | null = null;
      try {
        ticker = parseBookTicker(
          await this.fetchJson(`/fapi/v1/ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`),
          symbol,
        );
        if (!ticker) throw new Error('INVALID_BOOK_TICKER');
        successes += 1;
      } catch (error) {
        failures += 1;
        this.pushError(`bookTicker:${symbol}`, error);
      }
      try {
        orderBook = parseOrderBook(
          await this.fetchJson(`/fapi/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=10`),
        );
        if (!orderBook) throw new Error('INVALID_DEPTH');
        successes += 1;
      } catch (error) {
        failures += 1;
        this.pushError(`depth:${symbol}`, error);
      }
      const previous = this.symbols.get(symbol) ?? emptySymbol(symbol);
      const updatedAt = Date.now();
      const orderBookHistory: readonly OrderBookHistoryPoint[] = orderBook
        ? [...previous.orderBookHistory, { timestamp: updatedAt, orderBook }].slice(-120)
        : previous.orderBookHistory;
      this.symbols.set(symbol, {
        ...previous,
        ticker: ticker ?? previous.ticker,
        orderBook: orderBook ?? previous.orderBook,
        orderBookHistory,
        lastPrice: deriveLastPrice({ ...previous, ticker: ticker ?? previous.ticker }),
        updatedAt,
      });
    });
    this.tickerRefreshing = false;
    this.finishCycle(successes, failures);
  }


  private async refreshTrades(): Promise<void> {
    if (this.tradeRefreshing || !this.started) return;
    this.tradeRefreshing = true;
    let successes = 0;
    let failures = 0;
    await this.mapWithConcurrency(this.config.symbols, this.config.maxConcurrency, async (symbol) => {
      try {
        const fetched = parseAggTrades(await this.fetchJson(
          `/fapi/v1/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=${Math.floor(this.config.tradeLimit)}`,
        ));
        if (fetched.length === 0) throw new Error('EMPTY_AGG_TRADES');
        const previous = this.symbols.get(symbol) ?? emptySymbol(symbol);
        const byId = new Map<number, TradePrint>();
        for (const trade of previous.trades) byId.set(trade.id, trade);
        for (const trade of fetched) byId.set(trade.id, trade);
        const trades = [...byId.values()]
          .sort((a, b) => a.timestamp - b.timestamp || a.id - b.id)
          .slice(-Math.max(100, Math.min(5000, this.config.tradeLimit * 2)));
        this.symbols.set(symbol, { ...previous, trades, updatedAt: Date.now() });
        successes += 1;
      } catch (error) {
        failures += 1;
        this.pushError(`aggTrades:${symbol}`, error);
      }
    });
    this.tradeRefreshing = false;
    this.finishCycle(successes, failures);
  }


  private async refreshDerivatives(): Promise<void> {
    if (this.derivativesRefreshing || !this.started) return;
    this.derivativesRefreshing = true;
    let successes = 0;
    let failures = 0;
    await this.mapWithConcurrency(this.config.symbols, this.config.maxConcurrency, async (symbol) => {
      const requests = await Promise.allSettled([
        this.fetchJson(`/fapi/v1/fundingRate?symbol=${encodeURIComponent(symbol)}&limit=100`),
        this.fetchJson(`/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`),
        this.fetchJson(`/futures/data/globalLongShortAccountRatio?symbol=${encodeURIComponent(symbol)}&period=5m&limit=100`),
      ]);
      const previous = this.symbols.get(symbol) ?? emptySymbol(symbol);
      const funding = requests[0]?.status === 'fulfilled' ? parseFundingRates(requests[0].value) : [];
      const openInterest = requests[1]?.status === 'fulfilled' ? parseOpenInterest(requests[1].value) : null;
      const ratios = requests[2]?.status === 'fulfilled' ? parseLongShortRatios(requests[2].value) : [];
      if (funding.length === 0 && openInterest === null && ratios.length === 0) {
        failures += 1;
        for (const result of requests) if (result.status === 'rejected') this.pushError(`derivatives:${symbol}`, result.reason);
        return;
      }
      const mergeByTime = <T extends { timestamp: number }>(oldValues: readonly T[], newValues: readonly T[], limit = 1000): T[] => {
        const map = new Map<number, T>();
        for (const point of oldValues) map.set(point.timestamp, point);
        for (const point of newValues) map.set(point.timestamp, point);
        return [...map.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
      };
      const openInterestValues = mergeByTime(
        previous.derivatives.openInterest,
        openInterest ? [openInterest] : [],
      );
      this.symbols.set(symbol, {
        ...previous,
        derivatives: {
          fundingRates: mergeByTime(previous.derivatives.fundingRates, funding),
          openInterest: openInterestValues,
          longShortRatios: mergeByTime(previous.derivatives.longShortRatios, ratios),
          updatedAt: Date.now(),
        },
        updatedAt: Date.now(),
      });
      successes += 1;
      for (const result of requests) if (result.status === 'rejected') this.pushError(`derivatives-partial:${symbol}`, result.reason);
    });
    this.derivativesRefreshing = false;
    this.finishCycle(successes, failures);
  }

  private finishCycle(successes: number, failures: number): void {
    if (!this.started) return;
    const hasData = [...this.symbols.values()].some((item) => item.lastPrice > 0);
    if (!hasData) this.status = 'offline';
    else if (failures > 0) this.status = successes > 0 ? 'degraded' : 'offline';
    else this.status = 'live';
    this.lastUpdated = Date.now();
    this.publish();
  }

  private publish(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try { listener(snapshot); } catch { /* listener rusak tidak boleh mematikan feeder */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Paper execution engine (isolated margin, simulated fills only)
// ---------------------------------------------------------------------------

function paperHydrateError(code: string): never {
  const failure = new Error(code);
  (failure as Error & { code: string }).code = code;
  throw failure;
}

export type ExecutionEventType =
  | 'SCANNING'
  | 'SIGNAL_CONFIRMED'
  | 'SIGNAL_REJECTED'
  | 'ENTRY'
  | 'EXIT_TP'
  | 'EXIT_SL';

export interface ExecutionEvent {
  readonly id: string;
  readonly type: ExecutionEventType;
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly side: 'LONG' | 'SHORT' | null;
  readonly price: number;
  readonly score: number;
  readonly timestamp: number;
  readonly message: string;
  readonly tradeId: string | null;
}

export interface PaperConfig extends MicrostructureConfig {
  readonly startingEquityUsd: number;
  readonly maxActivePositions: number;
  readonly cooldownMs: number;
  readonly takeProfitPct: number;
  readonly stopLossPct: number;
  readonly atrMultiplier: number;
  readonly useAtrTakeProfit: boolean;
  readonly leverage: number;
  readonly maxMarginFractionPerTrade: number;
  readonly minFractionWhenConfirmed: number;
  readonly minMarginUsd: number;
  readonly feeBpsPerSide: number;
  readonly slippageBpsPerSide: number;
  /** Maximum gross notional as a fraction of starting equity (not margin). */
  readonly maxNotionalFraction: number;
  readonly signalThreshold: number;
  readonly requireOrderBook: boolean;
  /** Tolak entry bila data pasar lebih tua dari batas ini. */
  readonly maxDataAgeMs: number;
}

export const DEFAULT_PAPER_CONFIG: PaperConfig = {
  startingEquityUsd: 10_000,
  maxActivePositions: 2,
  cooldownMs: 180_000,
  takeProfitPct: 0.03,
  stopLossPct: 0.015,
  atrMultiplier: 1.8,
  useAtrTakeProfit: true,
  leverage: 3,
  maxMarginFractionPerTrade: 0.1,
  minFractionWhenConfirmed: 0.01,
  minMarginUsd: 20,
  feeBpsPerSide: 4,
  slippageBpsPerSide: 1,
  maxNotionalFraction: 0.1,
  signalThreshold: 0.65,
  maxSpreadBps: 10,
  minBookLiquidityUsd: 250_000,
  requireOrderBook: true,
  maxDataAgeMs: 90_000,
};

export interface PaperPosition {
  readonly id: string;
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly side: 'LONG' | 'SHORT';
  readonly entryPrice: number;
  readonly marginUsd: number;
  readonly notionalUsd: number;
  readonly quantity: number;
  readonly takeProfitPrice: number;
  readonly stopLossPrice: number;
  readonly openedAt: number;
  readonly score: number;
  readonly kellyFraction: number;
  readonly marginMode: 'ISOLATED';
  readonly leverage: number;
  readonly referenceEntryPrice: number;
  readonly entryFeeUsd: number;
  readonly entrySlippageUsd: number;
}

export interface PaperTradeLog {
  readonly id: string;
  readonly symbol: string;
  readonly timeframe: TimeframeId;
  readonly side: 'LONG' | 'SHORT';
  readonly entryPrice: number;
  readonly exitPrice: number;
  readonly marginUsd: number;
  readonly pnlUsd: number;
  readonly pnlPctOnMargin: number;
  readonly reason: 'TAKE_PROFIT' | 'STOP_LOSS';
  readonly openedAt: number;
  readonly closedAt: number;
  readonly score: number;
  readonly quantity: number;
  readonly leverage: number;
  readonly notionalUsd: number;
  readonly referenceExitPrice: number;
  readonly grossPnlUsd: number;
  readonly entryFeeUsd: number;
  readonly entrySlippageUsd: number;
  readonly exitFeeUsd: number;
  readonly feeUsd: number;
  readonly slippageUsd: number;
  readonly exitSlippageUsd: number;
}

export interface PaperState {
  readonly status: 'SCANNING' | 'SIGNAL_CONFIRMED';
  readonly equityUsd: number;
  readonly realisedPnlUsd: number;
  readonly openPositions: readonly PaperPosition[];
  readonly log: readonly PaperTradeLog[];
  readonly equityCurve: readonly EquityPoint[];
  readonly lastEvaluatedAt: number;
  readonly paperOnly: true;
  readonly liveTrading: false;
}

export class PaperExecutionEngine {
  private config: PaperConfig;
  private positions: PaperPosition[] = [];
  private log: PaperTradeLog[] = [];
  private realisedPnlUsd = 0;
  private readonly latestPrices = new Map<string, number>();
  private readonly equityCurve: EquityPoint[] = [];
  private readonly cooldownUntil = new Map<string, number>();
  private readonly listeners = new Set<(event: ExecutionEvent) => void>();
  private status: 'SCANNING' | 'SIGNAL_CONFIRMED' = 'SCANNING';
  private firstEvaluation = true;
  private sequence = 0;

  public constructor(config: Partial<PaperConfig> = {}) {
    this.config = { ...DEFAULT_PAPER_CONFIG, ...config };
    this.validateExecutionConfig(this.config);
  }

  private validateExecutionConfig(config: PaperConfig): void {
    if (!Number.isFinite(config.leverage) || config.leverage <= 0 || config.leverage > 10
      || !Number.isFinite(config.feeBpsPerSide) || config.feeBpsPerSide < 0 || config.feeBpsPerSide > 10
      || !Number.isFinite(config.slippageBpsPerSide) || config.slippageBpsPerSide < 0 || config.slippageBpsPerSide > 10
      || !Number.isFinite(config.maxNotionalFraction) || config.maxNotionalFraction <= 0 || config.maxNotionalFraction > 0.1) {
      throw new Error('PAPER_CONFIG_INVALID_EXECUTION_COST_OR_EXPOSURE');
    }
  }

  public getConfig(): PaperConfig {
    return this.config;
  }

  public setConfig(patch: Partial<PaperConfig>): void {
    const next = { ...this.config, ...patch };
    this.validateExecutionConfig(next);
    this.config = next;
  }

  /** Event stream untuk visualizer; tidak ada efek samping jaringan/order. */
  public onEvent(listener: (event: ExecutionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  public getState(): PaperState {
    return {
      status: this.status,
      equityUsd: this.calculateEquity(),
      realisedPnlUsd: this.realisedPnlUsd,
      openPositions: [...this.positions],
      log: [...this.log],
      equityCurve: this.getEquityCurve(),
      lastEvaluatedAt: Date.now(),
      paperOnly: true,
      liveTrading: false,
    };
  }

  /**
   * Restore a validated persisted paper state. Additive and fail-closed: a
   * malformed or live-trading snapshot is rejected before any field changes.
   * This enables restart recovery without inventing fills or PnL.
   */
  public hydrate(state: PaperState): void {
    const s = state as PaperState | null;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw paperHydrateError('PAPER_HYDRATE_INVALID_STATE');
    if (s.paperOnly !== true || s.liveTrading !== false) throw paperHydrateError('PAPER_HYDRATE_LIVE_REJECTED');
    if (s.status !== 'SCANNING' && s.status !== 'SIGNAL_CONFIRMED') throw paperHydrateError('PAPER_HYDRATE_INVALID_STATUS');
    if (!Number.isFinite(s.equityUsd) || s.equityUsd <= 0 || !Number.isFinite(s.realisedPnlUsd)) throw paperHydrateError('PAPER_HYDRATE_INVALID_EQUITY');
    if (!Number.isFinite(s.lastEvaluatedAt) || s.lastEvaluatedAt < 0) throw paperHydrateError('PAPER_HYDRATE_INVALID_TIME');
    if (!Array.isArray(s.openPositions) || s.openPositions.length > 200
      || !Array.isArray(s.log) || s.log.length > 200
      || !Array.isArray(s.equityCurve) || s.equityCurve.length > 5000) throw paperHydrateError('PAPER_HYDRATE_INVALID_ARRAYS');
    const positive = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value > 0;
    const finite = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
    for (const p of s.openPositions) {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[A-Za-z0-9._:-]{1,96}$/.test(p.id)
        || typeof p.symbol !== 'string' || !/^[A-Z0-9]{5,20}$/.test(p.symbol)
        || (p.side !== 'LONG' && p.side !== 'SHORT')
        || !positive(p.entryPrice) || !positive(p.marginUsd) || !positive(p.notionalUsd) || !positive(p.quantity)
        || !positive(p.takeProfitPrice) || !positive(p.stopLossPrice) || !finite(p.openedAt)
        || !finite(p.score) || !finite(p.kellyFraction) || p.kellyFraction < 0 || p.kellyFraction > 1
        || p.marginMode !== 'ISOLATED'
        || !positive(p.leverage ?? this.config.leverage)
        || !positive(p.referenceEntryPrice ?? p.entryPrice)
        || !finite(p.entryFeeUsd ?? 0) || (p.entryFeeUsd ?? 0) < 0
        || !finite(p.entrySlippageUsd ?? 0) || (p.entrySlippageUsd ?? 0) < 0
        || (p.side === 'LONG' && p.stopLossPrice >= p.entryPrice)
        || (p.side === 'SHORT' && p.stopLossPrice <= p.entryPrice)) throw paperHydrateError('PAPER_HYDRATE_INVALID_POSITION');
    }
    for (const trade of s.log) {
      if (!trade || typeof trade !== 'object' || typeof trade.id !== 'string'
        || typeof trade.symbol !== 'string' || (trade.side !== 'LONG' && trade.side !== 'SHORT')
        || !positive(trade.entryPrice) || !positive(trade.exitPrice) || !positive(trade.marginUsd)
        || !finite(trade.pnlUsd) || !finite(trade.pnlPctOnMargin)
        || (trade.reason !== 'TAKE_PROFIT' && trade.reason !== 'STOP_LOSS')
        || !finite(trade.openedAt) || !finite(trade.closedAt) || !finite(trade.score)
        || !positive(trade.quantity ?? 1) || !positive(trade.leverage ?? this.config.leverage)
        || !positive(trade.notionalUsd ?? trade.marginUsd * this.config.leverage)
        || !positive(trade.referenceExitPrice ?? trade.exitPrice)
        || !finite(trade.grossPnlUsd ?? trade.pnlUsd) || !finite(trade.entryFeeUsd ?? 0)
        || !finite(trade.entrySlippageUsd ?? 0) || !finite(trade.exitFeeUsd ?? 0) || !finite(trade.feeUsd ?? 0)
        || !finite(trade.slippageUsd ?? 0) || !finite(trade.exitSlippageUsd ?? 0)) throw paperHydrateError('PAPER_HYDRATE_INVALID_LOG');
    }
    let previous = Number.NEGATIVE_INFINITY;
    for (const point of s.equityCurve) {
      if (!point || !finite(point.timestamp) || point.timestamp <= previous || !finite(point.equity) || point.equity <= 0) {
        throw paperHydrateError('PAPER_HYDRATE_INVALID_EQUITY_CURVE');
      }
      previous = point.timestamp;
    }
    const ids = s.openPositions.map((p) => p.id);
    if (new Set(ids).size !== ids.length) throw paperHydrateError('PAPER_HYDRATE_DUPLICATE_POSITION');
    this.positions = s.openPositions.map((p) => ({ ...p,
      leverage: p.leverage ?? this.config.leverage,
      referenceEntryPrice: p.referenceEntryPrice ?? p.entryPrice,
      entryFeeUsd: p.entryFeeUsd ?? p.notionalUsd * this.config.feeBpsPerSide / 10_000,
      entrySlippageUsd: p.entrySlippageUsd ?? 0,
    }));
    this.log = s.log.map((trade) => ({ ...trade,
      quantity: trade.quantity ?? trade.notionalUsd / trade.entryPrice,
      leverage: trade.leverage ?? this.config.leverage,
      notionalUsd: trade.notionalUsd ?? trade.marginUsd * this.config.leverage,
      referenceExitPrice: trade.referenceExitPrice ?? trade.exitPrice,
      grossPnlUsd: trade.grossPnlUsd ?? trade.pnlUsd,
      entryFeeUsd: trade.entryFeeUsd ?? 0,
      entrySlippageUsd: trade.entrySlippageUsd ?? 0,
      exitFeeUsd: trade.exitFeeUsd ?? 0,
      feeUsd: trade.feeUsd ?? 0,
      slippageUsd: trade.slippageUsd ?? 0,
      exitSlippageUsd: trade.exitSlippageUsd ?? 0,
    }));
    this.realisedPnlUsd = s.realisedPnlUsd;
    this.equityCurve.length = 0;
    for (const point of s.equityCurve) this.equityCurve.push({ ...point });
    this.status = s.status;
    this.latestPrices.clear();
    for (const trade of s.log) this.latestPrices.set(trade.symbol, trade.exitPrice);
    for (const p of s.openPositions) this.latestPrices.set(p.symbol, p.entryPrice);
    this.cooldownUntil.clear();
    for (const trade of s.log) this.cooldownUntil.set(trade.symbol, trade.closedAt + this.config.cooldownMs);
    this.firstEvaluation = false;
  }

  /** Strategy-level mark-to-market history for EQ-only quant formulas. */
  public getEquityCurve(): readonly EquityPoint[] {
    return this.equityCurve.map((point) => ({ ...point }));
  }

  /** Closed paper-only trade outcomes for strategy diagnostics; memory-only and capped at 200. */
  public getTradeHistory(): readonly PaperTradeLog[] {
    return this.log.map((trade) => ({ ...trade }));
  }

  /** Satu tick evaluasi: cek exit dulu, lalu evaluasi entry sinyal. */
  public evaluate(snapshot: QuantSnapshot, market: SymbolMarketData): ExecutionEvent[] {
    const emitted: ExecutionEvent[] = [];
    const now = snapshot.evaluatedAt;
    const price = market.lastPrice > 0 ? market.lastPrice : 0;
    if (price > 0 && Number.isFinite(price)) this.latestPrices.set(snapshot.symbol, price);
    const emit = (event: Omit<ExecutionEvent, 'id' | 'timestamp'>): void => {
      const complete: ExecutionEvent = {
        ...event,
        id: `evt-${Date.now()}-${(this.sequence += 1)}`,
        timestamp: now,
      };
      emitted.push(complete);
      for (const listener of this.listeners) {
        try { listener(complete); } catch { /* listener rusak diabaikan */ }
      }
    };

    const previousStatus = this.status;
    // 1) AUTO SELL / CLOSE: pantau harga live untuk posisi symbol ini.
    const remaining: PaperPosition[] = [];
    for (const position of this.positions) {
      if (position.symbol !== snapshot.symbol || !(price > 0)) {
        remaining.push(position);
        continue;
      }
      const hitTakeProfit = position.side === 'LONG'
        ? price >= position.takeProfitPrice
        : price <= position.takeProfitPrice;
      const hitStopLoss = position.side === 'LONG'
        ? price <= position.stopLossPrice
        : price >= position.stopLossPrice;
      if (!hitTakeProfit && !hitStopLoss) {
        remaining.push(position);
        continue;
      }
      const reason = hitTakeProfit ? 'TAKE_PROFIT' : 'STOP_LOSS';
      const exit = this.calculateExit(position, price);
      const pnlUsd = exit.pnlUsd;
      this.realisedPnlUsd += pnlUsd;
      this.log.push({
        id: position.id,
        symbol: position.symbol,
        timeframe: position.timeframe,
        side: position.side,
        entryPrice: position.entryPrice,
        exitPrice: exit.executionPrice,
        marginUsd: position.marginUsd,
        pnlUsd,
        pnlPctOnMargin: position.marginUsd > 0 ? (pnlUsd / position.marginUsd) * 100 : 0,
        reason,
        openedAt: position.openedAt,
        closedAt: now,
        score: position.score,
        quantity: position.quantity,
        leverage: position.leverage,
        notionalUsd: position.notionalUsd,
        referenceExitPrice: price,
        grossPnlUsd: exit.grossPnlUsd,
        entryFeeUsd: position.entryFeeUsd,
        entrySlippageUsd: position.entrySlippageUsd,
        exitFeeUsd: exit.feeUsd,
        feeUsd: position.entryFeeUsd + exit.feeUsd,
        slippageUsd: position.entrySlippageUsd + exit.slippageUsd,
        exitSlippageUsd: exit.slippageUsd,
      });
      if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
      this.cooldownUntil.set(position.symbol, now + this.config.cooldownMs);
      emit({
        type: reason === 'TAKE_PROFIT' ? 'EXIT_TP' : 'EXIT_SL',
        symbol: position.symbol,
        timeframe: position.timeframe,
        side: position.side,
        price,
        score: position.score,
        message: reason === 'TAKE_PROFIT'
          ? 'SELL - PROFIT LOCKED'
          : 'STOP LOSS HIT',
        tradeId: position.id,
      });
    }
    this.positions = remaining;
    this.recordEquityPoint(now);
    // One task may commit one fill only. Do not close and reopen in one tick.
    if (emitted.some((event) => event.type === 'EXIT_TP' || event.type === 'EXIT_SL')) {
      this.status = 'SCANNING';
      this.firstEvaluation = false;
      this.recordEquityPoint(now);
      return emitted;
    }

    // 2) SCANNING: tanpa skor >= threshold + filter lolos, tidak ada petir/posisi.
    const score = Math.abs(snapshot.compositeAlphaScore);
    const threshold = Math.max(this.config.signalThreshold, snapshot.direction === 'NEUTRAL' ? 1 : 0);
    if (score < threshold || snapshot.direction === 'NEUTRAL') {
      const shouldAnnounceScan = this.firstEvaluation || previousStatus === 'SIGNAL_CONFIRMED';
      this.status = 'SCANNING';
      this.firstEvaluation = false;
      if (shouldAnnounceScan && emitted.length === 0) {
        emit({
          type: 'SCANNING',
          symbol: snapshot.symbol,
          timeframe: snapshot.timeframe,
          side: null,
          price,
          score: snapshot.compositeAlphaScore,
          message: 'SCANNING - TIDAK ADA SINYAL VALID',
          tradeId: null,
        });
      }
      return emitted;
    }

    // RISK_FILTER (ADX/DMI) hanya mengatur ambang kekuatan tren, bukan arah.
    const riskStrength = Number.isFinite(snapshot.riskFilterStrength)
      ? clamp(snapshot.riskFilterStrength, 0, 1)
      : 1;
    if (riskStrength < 0.2) {
      emit({
        type: 'SIGNAL_REJECTED',
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        side: snapshot.direction,
        price,
        score: snapshot.compositeAlphaScore,
        message: 'SIGNAL DITOLAK - TREND_FILTER_LEMAH',
        tradeId: null,
      });
      return emitted;
    }

    const dataAge = market.updatedAt > 0 ? now - market.updatedAt : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(dataAge) || dataAge > this.config.maxDataAgeMs) {
      emit({
        type: 'SIGNAL_REJECTED',
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        side: snapshot.direction,
        price,
        score: snapshot.compositeAlphaScore,
        message: 'SIGNAL DITOLAK - DATA_STALE',
        tradeId: null,
      });
      return emitted;
    }

    const micro = computeMicrostructure(market.ticker, market.orderBook, this.config);
    const filtersPass = micro.spreadPass && micro.liquidityPass &&
      (!this.config.requireOrderBook || market.orderBook !== null);
    if (!filtersPass || !(price > 0)) {
      emit({
        type: 'SIGNAL_REJECTED',
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        side: snapshot.direction,
        price,
        score: snapshot.compositeAlphaScore,
        message: `SIGNAL DITOLAK - ${filtersPass ? 'HARGA_INVALID' : 'LIQUIDITY_OR_SPREAD_FILTER'}`,
        tradeId: null,
      });
      return emitted;
    }
    if (this.positions.length >= this.config.maxActivePositions ||
        now < (this.cooldownUntil.get(snapshot.symbol) ?? 0)) {
      emit({
        type: 'SIGNAL_REJECTED',
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        side: snapshot.direction,
        price,
        score: snapshot.compositeAlphaScore,
        message: this.positions.length >= this.config.maxActivePositions
          ? 'SIGNAL DITOLAK - MAX POSISI AKTIF'
          : 'SIGNAL DITOLAK - COOLDOWN',
        tradeId: null,
      });
      return emitted;
    }

    // 3) SIGNAL CONFIRMED -> ENTRY simulasi margin isolated.
    this.status = 'SIGNAL_CONFIRMED';
    this.firstEvaluation = false;
    const side = snapshot.direction;
    emit({
      type: 'SIGNAL_CONFIRMED',
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      side,
      price,
      score: snapshot.compositeAlphaScore,
      message: `SIGNAL CONFIRMED - ${side}`,
      tradeId: null,
    });

    const kellyFraction = clamp(snapshot.diagnostics.kellyFraction, 0, this.config.maxMarginFractionPerTrade);
    const fraction = clamp(
      Math.max(this.config.minFractionWhenConfirmed, kellyFraction),
      0,
      this.config.maxMarginFractionPerTrade,
    );
    const equity = this.calculateEquity();
    const leverage = this.config.leverage;
    const maxNotionalUsd = this.config.startingEquityUsd * this.config.maxNotionalFraction;
    const maxMarginUsd = maxNotionalUsd / leverage;
    const requestedMarginUsd = Math.max(this.config.minMarginUsd, equity * fraction);
    const marginUsd = Math.min(requestedMarginUsd, maxMarginUsd);
    if (!Number.isFinite(leverage) || leverage <= 0 || !Number.isFinite(maxNotionalUsd)
      || maxNotionalUsd <= 0 || marginUsd < this.config.minMarginUsd || marginUsd > equity) {
      emit({
        type: 'SIGNAL_REJECTED',
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        side,
        price,
        score: snapshot.compositeAlphaScore,
        message: 'SIGNAL DITOLAK - MARGIN MELEBIHI EKUITAS',
        tradeId: null,
      });
      return emitted;
    }
    const notionalUsd = marginUsd * leverage;
    const entryPrice = this.applySlippage(price, side, true);
    const quantity = notionalUsd / entryPrice;
    const entryFeeUsd = Math.round(entryPrice * quantity * (this.config.feeBpsPerSide / 10_000) * 1e8) / 1e8;
    const entrySlippageUsd = Math.round(Math.abs(entryPrice - price) * quantity * 1e8) / 1e8;
    const atrPct = price > 0 ? snapshot.diagnostics.atr / price : 0;
    const takeProfitPct = this.config.useAtrTakeProfit && atrPct > 0
      ? Math.max(this.config.takeProfitPct, atrPct * this.config.atrMultiplier)
      : this.config.takeProfitPct;
    const directionSign = side === 'LONG' ? 1 : -1;
    const position: PaperPosition = {
      id: `paper-${Date.now()}-${(this.sequence += 1)}`,
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      side,
      entryPrice,
      marginUsd,
      notionalUsd,
      quantity,
      takeProfitPrice: entryPrice * (1 + directionSign * takeProfitPct),
      stopLossPrice: entryPrice * (1 - directionSign * this.config.stopLossPct),
      openedAt: now,
      score: snapshot.compositeAlphaScore,
      kellyFraction,
      marginMode: 'ISOLATED',
      leverage,
      referenceEntryPrice: price,
      entryFeeUsd,
      entrySlippageUsd,
    };
    this.positions.push(position);
    this.recordEquityPoint(now);
    emit({
      type: 'ENTRY',
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      side,
      price,
      score: snapshot.compositeAlphaScore,
      message: `BUY/LONG SIMULASI - TP ${(takeProfitPct * 100).toFixed(2)}% SL ${(this.config.stopLossPct * 100).toFixed(2)}%`,
      tradeId: position.id,
    });
    return emitted;
  }

  private applySlippage(referencePrice: number, side: 'LONG' | 'SHORT', entry: boolean): number {
    const rate = this.config.slippageBpsPerSide / 10_000;
    const adverse = (side === 'LONG' && entry) || (side === 'SHORT' && !entry);
    const raw = referencePrice * (adverse ? 1 + rate : 1 - rate);
    return Math.round(raw * 1e10) / 1e10;
  }

  private calculateExit(position: PaperPosition, referenceExitPrice: number): {
    executionPrice: number; feeUsd: number; slippageUsd: number; grossPnlUsd: number; pnlUsd: number;
  } {
    const executionPrice = this.applySlippage(referenceExitPrice, position.side, false);
    const feeUsd = Math.round(executionPrice * position.quantity * this.config.feeBpsPerSide / 10_000 * 1e8) / 1e8;
    const slippageUsd = Math.round(Math.abs(executionPrice - referenceExitPrice) * position.quantity * 1e8) / 1e8;
    const grossPnlUsd = (position.side === 'LONG' ? 1 : -1)
      * (executionPrice - position.entryPrice) * position.quantity;
    const pnlUsd = grossPnlUsd - position.entryFeeUsd - feeUsd;
    return { executionPrice, feeUsd, slippageUsd, grossPnlUsd, pnlUsd };
  }

  private calculateEquity(): number {
    let equity = this.config.startingEquityUsd + this.realisedPnlUsd;
    for (const position of this.positions) {
      const mark = this.latestPrices.get(position.symbol);
      if (mark === undefined || !(mark > 0)) continue;
      const liquidation = this.calculateExit(position, mark);
      equity += liquidation.pnlUsd;
    }
    return Number.isFinite(equity) ? Math.max(0, equity) : this.config.startingEquityUsd;
  }

  private recordEquityPoint(timestamp: number): void {
    if (!Number.isFinite(timestamp)) return;
    const equity = this.calculateEquity();
    const last = this.equityCurve[this.equityCurve.length - 1];
    if (last && timestamp < last.timestamp) return;
    const point: EquityPoint = { timestamp, equity };
    if (last && timestamp === last.timestamp) this.equityCurve[this.equityCurve.length - 1] = point;
    else this.equityCurve.push(point);
    if (this.equityCurve.length > 1000) this.equityCurve.splice(0, this.equityCurve.length - 1000);
  }

}
