/**
 * marketDataQuality.ts — HAMBATAN 9 (Kualitas Data Pasar)
 *
 * Fail-closed quality gate untuk seluruh universe/simbol dan seluruh timeframe
 * (M5, M15, H1, H4, D1, W1). Data buruk ditolak/DROP sebelum snapshot
 * diteruskan ke Quant Engine maupun PaperExecutionEngine.
 *
 * Rp0/public data only. Tidak ada kunci API, order, withdrawal, atau perubahan
 * Kill Switch / autonomy stage. Proposal-only, liveTrading selalu false.
 */
import type { BookTicker, Candle, OrderBook, TimeframeId } from './quantEngine.ts';

/** Enam timeframe yang wajib lolos guard sebelum sinyal masuk Quant. */
export const QUALITY_TIMEFRAMES: readonly TimeframeId[] = ['M5', 'M15', 'H1', 'H4', 'D1', 'W1'];

/** Interval/ms dan batas usia data per timeframe (sumber tunggal guard). */
export const QUALITY_TIMEFRAME_MS: Readonly<Record<TimeframeId, number>> = {
  M5: 300_000,
  M15: 900_000,
  M30: 1_800_000,
  H1: 3_600_000,
  H4: 14_400_000,
  D1: 86_400_000,
  W1: 604_800_000,
};

export const QUALITY_REASONS = {
  EXCHANGE_INFO_INVALID: 'EXCHANGE_INFO_INVALID',
  SYMBOL_NOT_ALLOWED: 'SYMBOL_NOT_ALLOWED',
  SYMBOL_METADATA_DUPLICATE: 'SYMBOL_METADATA_DUPLICATE',
  SYMBOL_NOT_LISTED: 'SYMBOL_NOT_LISTED',
  SYMBOL_NOT_ACTIVE_USDT_PERPETUAL: 'SYMBOL_NOT_ACTIVE_USDT_PERPETUAL',
  KLINE_SCHEMA_INVALID: 'KLINE_SCHEMA_INVALID',
  KLINE_EMPTY: 'KLINE_EMPTY',
  KLINE_VALUE_INVALID: 'KLINE_VALUE_INVALID',
  KLINE_VOLUME_INVALID: 'KLINE_VOLUME_INVALID',
  KLINE_DUPLICATE: 'KLINE_DUPLICATE',
  KLINE_OUT_OF_ORDER: 'KLINE_OUT_OF_ORDER',
  KLINE_INTERVAL_GAP: 'KLINE_INTERVAL_GAP',
  KLINE_FUTURE_CANDLE: 'KLINE_FUTURE_CANDLE',
  KLINE_UNCLOSED_INTERNAL: 'KLINE_UNCLOSED_INTERNAL',
  KLINE_PRICE_ANOMALY: 'KLINE_PRICE_ANOMALY',
  KLINE_VOLUME_ANOMALY: 'KLINE_VOLUME_ANOMALY',
  INSUFFICIENT_CLOSED_CANDLES: 'INSUFFICIENT_CLOSED_CANDLES',
  KLINE_DATA_LATE: 'KLINE_DATA_LATE',
  KLINE_INTERVAL_INVALID: 'KLINE_INTERVAL_INVALID',
  BOOK_TICKER_INVALID: 'BOOK_TICKER_INVALID',
  ORDER_BOOK_INVALID: 'ORDER_BOOK_INVALID',
  ORDER_BOOK_UNSORTED: 'ORDER_BOOK_UNSORTED',
  ORDER_BOOK_CROSSED: 'ORDER_BOOK_CROSSED',
  BOOK_DATA_MISSING: 'BOOK_DATA_MISSING',
  SPREAD_TOO_WIDE: 'SPREAD_TOO_WIDE',
  LIQUIDITY_TOO_LOW: 'LIQUIDITY_TOO_LOW',
  CROSS_TIMEFRAME_MISSING: 'CROSS_TIMEFRAME_MISSING',
  CROSS_TIMEFRAME_STALE: 'CROSS_TIMEFRAME_STALE',
  CROSS_TIMEFRAME_DISPERSION: 'CROSS_TIMEFRAME_DISPERSION',
} as const;

export type QualityReason = typeof QUALITY_REASONS[keyof typeof QUALITY_REASONS];

export interface QualityOptions {
  /** Minimum candle tertutup yang diperlukan per timeframe. */
  minimumCandles: number;
  /** Maksimum candle yang dikembalikan. */
  candleLimit: number;
  /** Data dianggap stale bila umurnya lebih dari N interval. */
  maxDataAgeIntervals: number;
  /** Toleransi clock skew untuk timestamp masa depan (ms). */
  clockSkewMs: number;
  /** Lompatan close antarbar > persentase ini ditolak sebagai anomali harga. */
  maxCloseJumpPct: number;
  /** Volume > N kali median lookback ditolak sebagai anomali volume. */
  maxVolumeSpikeRatio: number;
  /** Jumlah bar historis untuk median volume. */
  volumeLookback: number;
  /** Ambang spread engine (bps). Tidak dilonggarkan dari default engine. */
  maxSpreadBps: number;
  /** Ambang kedalaman engine (USD). Tidak dilonggarkan dari default engine. */
  minBookLiquidityUsd: number;
  /** Minimum level per sisi order book. */
  depthLevels: number;
  /** Dispersion maksimum close lintas timeframe (fraksi terhadap median). */
  maxCrossTimeframeDispersion: number;
}

export const DEFAULT_QUALITY_OPTIONS: QualityOptions = {
  minimumCandles: 120,
  candleLimit: 250,
  maxDataAgeIntervals: 2,
  clockSkewMs: 30_000,
  maxCloseJumpPct: 0.5,
  maxVolumeSpikeRatio: 50,
  volumeLookback: 20,
  maxSpreadBps: 10,
  minBookLiquidityUsd: 250_000,
  depthLevels: 5,
  maxCrossTimeframeDispersion: 0.75,
};

/**
 * Ambang heuristik yang bisa dikalibrasi tanpa menyentuh kode. Spread/depth
 * sengaja disamakan dengan engine (10 bps / USD 250.000) dan TIDAK boleh
 * dilonggarkan lewat override mana pun.
 */
export const QUALITY_THRESHOLD_RATIONALE = Object.freeze({
  maxCloseJumpPct: 'Gate anomali harga: penutupan bar >50% dari bar sebelumnya ditolak (crypto ekstrem lebih jarang daripada data rusak).',
  maxVolumeSpikeRatio: 'Gate anomali volume: volume >50x median 20 bar terakhir ditolak.',
  maxCrossTimeframeDispersion: 'Konsistensi lintas timeframe: close terakhir enam timeframe dibatasi 75% terhadap median.',
  maxSpreadBps: 'Disamakan dengan Quant Engine; tidak boleh dilonggarkan.',
  minBookLiquidityUsd: 'USD 250.000, disamakan dengan Quant Engine; tidak boleh dilonggarkan.',
});

/** Override aman: spread/depth dipaksa kembali ke nilai engine. */
export function resolveQualityOptions(patch: Partial<QualityOptions> = {}): QualityOptions {
  const resolved = optionsOf(patch);
  return {
    ...resolved,
    maxSpreadBps: DEFAULT_QUALITY_OPTIONS.maxSpreadBps,
    minBookLiquidityUsd: DEFAULT_QUALITY_OPTIONS.minBookLiquidityUsd,
  };
}

const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;

function optionsOf(patch: Partial<QualityOptions> = {}): QualityOptions {
  return { ...DEFAULT_QUALITY_OPTIONS, ...patch };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

// ---------------------------------------------------------------------------
// Symbol eligibility
// ---------------------------------------------------------------------------

export function assertActiveUsdtPerpetual(exchangeInfo: unknown, symbol: string): {
  symbol: string;
  status: unknown;
  contractType: unknown;
  quoteAsset: unknown;
} {
  if (!exchangeInfo || typeof exchangeInfo !== 'object' || !Array.isArray((exchangeInfo as { symbols?: unknown }).symbols)) {
    throw new Error(QUALITY_REASONS.EXCHANGE_INFO_INVALID);
  }
  if (!SYMBOL_PATTERN.test(symbol)) throw new Error(QUALITY_REASONS.SYMBOL_NOT_ALLOWED);
  const symbols = (exchangeInfo as { symbols: unknown[] }).symbols;
  const matches = symbols.filter((item): item is Record<string, unknown> =>
    Boolean(item) && typeof item === 'object' && !Array.isArray(item) && (item as Record<string, unknown>).symbol === symbol);
  if (matches.length !== 1) {
    throw new Error(matches.length ? QUALITY_REASONS.SYMBOL_METADATA_DUPLICATE : QUALITY_REASONS.SYMBOL_NOT_LISTED);
  }
  const item = matches[0]!;
  if (item.status !== 'TRADING' || item.contractType !== 'PERPETUAL'
      || item.quoteAsset !== 'USDT' || item.marginAsset !== 'USDT') {
    throw new Error(QUALITY_REASONS.SYMBOL_NOT_ACTIVE_USDT_PERPETUAL);
  }
  return { symbol, status: item.status, contractType: item.contractType, quoteAsset: item.quoteAsset };
}

// ---------------------------------------------------------------------------
// Candles — kosong, duplikat, urutan, gap, nilai, umur, anomali harga/volume
// ---------------------------------------------------------------------------

export interface CandleParseResult {
  readonly candles: Candle[];
  readonly lastOpenTime: number;
  readonly dataAgeMs: number;
  readonly droppedOpenCandles: number;
}

export function parseClosedCandles(
  payload: unknown,
  intervalMs: number,
  now: number,
  patch: Partial<QualityOptions> = {},
): CandleParseResult {
  const options = optionsOf(patch);
  if (!Array.isArray(payload)) throw new Error(QUALITY_REASONS.KLINE_SCHEMA_INVALID);
  if (payload.length === 0) throw new Error(QUALITY_REASONS.KLINE_EMPTY);
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new Error(QUALITY_REASONS.KLINE_INTERVAL_INVALID);
  if (!Number.isFinite(now) || now <= 0) throw new Error(QUALITY_REASONS.KLINE_VALUE_INVALID);
  // Feeder menyimpan Candle ter-parse. Normalisasi ke format baris REST agar
  // jalur gate yang sama dipakai untuk data mentah maupun data in-memory.
  const rows = payload.every((row) => Array.isArray(row))
    ? payload
    : payload.map((row) => {
        const candle = row as Partial<Candle>;
        return [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.volume,
          Number(candle.openTime) + intervalMs - 1];
      });

  const result: Candle[] = [];
  const volumes: number[] = [];
  let previousOpenTime: number | null = null;
  let previousClose: number | null = null;
  let droppedOpenCandles = 0;

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!Array.isArray(row) || row.length < 7) throw new Error(QUALITY_REASONS.KLINE_SCHEMA_INVALID);
    const [openTime, open, high, low, close, volume, closeTime] = row.slice(0, 7).map(Number);
    if (![openTime, open, high, low, close, volume, closeTime].every(Number.isFinite)
        || !Number.isSafeInteger(openTime) || !Number.isSafeInteger(closeTime)
        || openTime <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
        || high < Math.max(open, close, low) || low > Math.min(open, close, high)
        || closeTime !== openTime + intervalMs - 1) {
      throw new Error(QUALITY_REASONS.KLINE_VALUE_INVALID);
    }
    if (volume <= 0) throw new Error(QUALITY_REASONS.KLINE_VOLUME_INVALID);
    if (previousOpenTime !== null) {
      if (openTime === previousOpenTime) throw new Error(QUALITY_REASONS.KLINE_DUPLICATE);
      if (openTime < previousOpenTime) throw new Error(QUALITY_REASONS.KLINE_OUT_OF_ORDER);
      if (openTime - previousOpenTime !== intervalMs) throw new Error(QUALITY_REASONS.KLINE_INTERVAL_GAP);
      if (previousClose !== null && previousClose > 0
          && Math.abs(close - previousClose) / previousClose > options.maxCloseJumpPct) {
        throw new Error(QUALITY_REASONS.KLINE_PRICE_ANOMALY);
      }
      if (volumes.length >= options.volumeLookback) {
        const reference = median(volumes.slice(-options.volumeLookback));
        if (Number.isFinite(reference) && reference > 0 && volume > reference * options.maxVolumeSpikeRatio) {
          throw new Error(QUALITY_REASONS.KLINE_VOLUME_ANOMALY);
        }
      }
    }
    previousOpenTime = openTime;
    if (openTime > now + options.clockSkewMs) throw new Error(QUALITY_REASONS.KLINE_FUTURE_CANDLE);
    if (closeTime >= now) {
      if (index !== rows.length - 1) throw new Error(QUALITY_REASONS.KLINE_UNCLOSED_INTERNAL);
      droppedOpenCandles += 1;
      continue;
    }
    const candle: Candle = { openTime, open, high, low, close, volume };
    result.push(candle);
    volumes.push(volume);
    previousClose = close;
  }

  if (result.length < options.minimumCandles) throw new Error(QUALITY_REASONS.INSUFFICIENT_CLOSED_CANDLES);
  const latest = result[result.length - 1]!;
  const dataAgeMs = now - (latest.openTime + intervalMs);
  if (!Number.isFinite(dataAgeMs) || dataAgeMs < -options.clockSkewMs
      || dataAgeMs > intervalMs * options.maxDataAgeIntervals) {
    throw new Error(QUALITY_REASONS.KLINE_DATA_LATE);
  }
  return {
    candles: result.slice(-options.candleLimit),
    lastOpenTime: latest.openTime,
    dataAgeMs,
    droppedOpenCandles,
  };
}

// ---------------------------------------------------------------------------
// Book ticker & order book
// ---------------------------------------------------------------------------

export function parseBookTicker(payload: unknown, symbol: string): BookTicker {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || (payload as { symbol?: unknown }).symbol !== symbol) {
    throw new Error(QUALITY_REASONS.BOOK_TICKER_INVALID);
  }
  const record = payload as Record<string, unknown>;
  const bidPrice = Number(record.bidPrice), bidQty = Number(record.bidQty);
  const askPrice = Number(record.askPrice), askQty = Number(record.askQty);
  if (![bidPrice, bidQty, askPrice, askQty].every(Number.isFinite)
      || bidPrice <= 0 || askPrice <= bidPrice || bidQty <= 0 || askQty <= 0) {
    throw new Error(QUALITY_REASONS.BOOK_TICKER_INVALID);
  }
  return { symbol, bidPrice, bidQty, askPrice, askQty };
}

export type ValidatedOrderBook = OrderBook & { lastUpdateId: number };

export function parseOrderBook(payload: unknown, patch: Partial<QualityOptions> = {}): ValidatedOrderBook {
  const options = optionsOf(patch);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(QUALITY_REASONS.ORDER_BOOK_INVALID);
  }
  const record = payload as Record<string, unknown>;
  const lastUpdateId = Number(record.lastUpdateId);
  if (!Number.isSafeInteger(lastUpdateId) || lastUpdateId < 0) {
    throw new Error(QUALITY_REASONS.ORDER_BOOK_INVALID);
  }
  const parseSide = (side: unknown, descending: boolean): { price: number; qty: number }[] => {
    if (!Array.isArray(side) || side.length < options.depthLevels) throw new Error(QUALITY_REASONS.ORDER_BOOK_INVALID);
    const levels = side.slice(0, 100).map((level) => {
      if (!Array.isArray(level) || level.length < 2) throw new Error(QUALITY_REASONS.ORDER_BOOK_INVALID);
      const price = Number(level[0]), qty = Number(level[1]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) {
        throw new Error(QUALITY_REASONS.ORDER_BOOK_INVALID);
      }
      return { price, qty };
    });
    for (let i = 1; i < levels.length; i += 1) {
      const previous = levels[i - 1]!, current = levels[i]!;
      if (descending ? previous.price < current.price : previous.price > current.price) {
        throw new Error(QUALITY_REASONS.ORDER_BOOK_UNSORTED);
      }
    }
    return levels;
  };
  const bids = parseSide(record.bids, true);
  const asks = parseSide(record.asks, false);
  if (bids[0]!.price >= asks[0]!.price) throw new Error(QUALITY_REASONS.ORDER_BOOK_CROSSED);
  return { bids, asks, lastUpdateId };
}

export interface SpreadDepthReport {
  readonly ok: boolean;
  readonly reason: QualityReason | null;
  readonly spreadBps: number | null;
  readonly depthUsd: number;
}

/** Spread/depth mengikuti ambang engine; tidak pernah dilonggarkan di guard. */
export function validateSpreadAndDepth(
  ticker: BookTicker | null,
  orderBook: OrderBook | null,
  patch: Partial<QualityOptions> = {},
): SpreadDepthReport {
  const options = optionsOf(patch);
  if (!ticker || !orderBook) {
    return { ok: false, reason: QUALITY_REASONS.BOOK_DATA_MISSING, spreadBps: null, depthUsd: 0 };
  }
  const mid = (ticker.bidPrice + ticker.askPrice) / 2;
  const spreadBps = mid > 0 ? ((ticker.askPrice - ticker.bidPrice) / mid) * 10_000 : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(spreadBps) || spreadBps > options.maxSpreadBps) {
    return { ok: false, reason: QUALITY_REASONS.SPREAD_TOO_WIDE, spreadBps, depthUsd: 0 };
  }
  let depthUsd = 0;
  for (const level of orderBook.bids) depthUsd += level.price * level.qty;
  for (const level of orderBook.asks) depthUsd += level.price * level.qty;
  if (!Number.isFinite(depthUsd) || depthUsd < options.minBookLiquidityUsd) {
    return { ok: false, reason: QUALITY_REASONS.LIQUIDITY_TOO_LOW, spreadBps, depthUsd };
  }
  return { ok: true, reason: null, spreadBps, depthUsd };
}

// ---------------------------------------------------------------------------
// Konsistensi lintas timeframe
// ---------------------------------------------------------------------------

export interface Rejection {
  readonly symbol: string;
  readonly timeframe?: TimeframeId;
  readonly reason: QualityReason;
  readonly detail?: string;
}

export interface CrossTimeframeReport {
  readonly ok: boolean;
  readonly reasons: QualityReason[];
  readonly closes: Partial<Record<TimeframeId, number>>;
  readonly dispersion: number | null;
}

export function checkCrossTimeframeConsistency(
  seriesByTimeframe: Partial<Record<TimeframeId, readonly Candle[]>>,
  now: number,
  patch: Partial<QualityOptions> = {},
): CrossTimeframeReport {
  const options = optionsOf(patch);
  const closes: Partial<Record<TimeframeId, number>> = {};
  const reasons: QualityReason[] = [];
  for (const timeframe of QUALITY_TIMEFRAMES) {
    const series = seriesByTimeframe[timeframe];
    const intervalMs = QUALITY_TIMEFRAME_MS[timeframe]!;
    if (!series || series.length === 0) {
      reasons.push(QUALITY_REASONS.CROSS_TIMEFRAME_MISSING);
      continue;
    }
    const latest = series[series.length - 1]!;
    if (!(latest.close > 0) || !Number.isFinite(latest.close)) {
      reasons.push(QUALITY_REASONS.KLINE_VALUE_INVALID);
      continue;
    }
    const age = now - (latest.openTime + intervalMs);
    if (!Number.isFinite(age) || latest.openTime > now || age > intervalMs * options.maxDataAgeIntervals) {
      reasons.push(QUALITY_REASONS.CROSS_TIMEFRAME_STALE);
      continue;
    }
    closes[timeframe] = latest.close;
  }
  const values = Object.values(closes);
  let dispersion: number | null = null;
  if (values.length === QUALITY_TIMEFRAMES.length) {
    const reference = median(values);
    dispersion = reference > 0 ? (Math.max(...values) - Math.min(...values)) / reference : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(dispersion) || dispersion > options.maxCrossTimeframeDispersion) {
      reasons.push(QUALITY_REASONS.CROSS_TIMEFRAME_DISPERSION);
    }
  }
  return { ok: reasons.length === 0, reasons, closes, dispersion };
}

export function assertCrossTimeframeConsistency(
  seriesByTimeframe: Partial<Record<TimeframeId, readonly Candle[]>>,
  now: number,
  patch: Partial<QualityOptions> = {},
): CrossTimeframeReport {
  const report = checkCrossTimeframeConsistency(seriesByTimeframe, now, patch);
  if (!report.ok) throw new Error(report.reasons[0] ?? QUALITY_REASONS.CROSS_TIMEFRAME_MISSING);
  return report;
}

// ---------------------------------------------------------------------------
// Universe-wide gate — dipanggil sebelum snapshot masuk ke Quant
// ---------------------------------------------------------------------------

export interface GateSymbolInput {
  readonly symbol: string;
  readonly candlesByTimeframe: Partial<Record<TimeframeId, unknown>>;
  readonly ticker?: unknown;
  readonly orderBook?: unknown;
  readonly updatedAt?: number;
}

export interface GateSnapshotInput {
  readonly symbols: Record<string, GateSymbolInput>;
  readonly now?: number;
}

export interface SymbolQualityReport {
  readonly symbol: string;
  readonly ok: boolean;
  readonly reasons: QualityReason[];
  readonly lastCloses: Partial<Record<TimeframeId, number>>;
  readonly dispersion: number | null;
  readonly spreadBps: number | null;
  readonly depthUsd: number;
}

export interface UniverseQualityReport {
  readonly ok: boolean;
  readonly now: number;
  readonly rejections: Rejection[];
  readonly symbols: Record<string, SymbolQualityReport>;
  readonly checkedSymbols: number;
  readonly checkedTimeframeSeries: number;
}

export interface GatedSnapshot {
  readonly status: string;
  readonly symbols: Record<string, {
    readonly symbol: string;
    readonly ticker: BookTicker | null;
    readonly orderBook: OrderBook | null;
    readonly candlesByTimeframe: Record<TimeframeId, readonly Candle[]>;
    readonly lastPrice: number;
    readonly updatedAt: number;
    readonly quality: SymbolQualityReport;
  }>;
  readonly errors: readonly string[];
  readonly lastUpdated: number;
  readonly quality: UniverseQualityReport;
}

function emptyCandles(): Record<TimeframeId, Candle[]> {
  return { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [], W1: [] };
}

/** Terima level order book mentah (array) maupun yang sudah ter-parse feeder. */
function normalizeOrderBookPayload(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const convert = (side: unknown): unknown => Array.isArray(side)
    ? side.map((level) => Array.isArray(level)
        ? level
        : level && typeof level === 'object'
          ? [Number((level as Record<string, unknown>).price), Number((level as Record<string, unknown>).qty)]
          : level)
    : side;
  return {
    lastUpdateId: record.lastUpdateId ?? 0,
    bids: convert(record.bids),
    asks: convert(record.asks),
  };
}

/**
 * Validasi seluruh universe × enam timeframe. Data yang gagal validasi
 * dibuang (candle menjadi kosong, ticker/depth null) sehingga tidak pernah
 * sampai ke Quant Engine / PaperExecutionEngine.
 */
export function applyQualityGate(
  snapshot: GateSnapshotInput,
  patch: Partial<QualityOptions> = {},
): GatedSnapshot {
  // Gate universe selalu memakai ambang engine; override spread/depth ditolak.
  const options = resolveQualityOptions(patch);
  const now = Number.isFinite(snapshot.now) ? (snapshot.now as number) : Date.now();
  const rejections: Rejection[] = [];
  const symbols: GatedSnapshot['symbols'] = {};
  const reports: Record<string, SymbolQualityReport> = {};
  let checkedTimeframeSeries = 0;

  for (const [key, input] of Object.entries(snapshot.symbols ?? {})) {
    const symbol = typeof input?.symbol === 'string' ? input.symbol : key;
    const reasons: QualityReason[] = [];
    const cleanCandles = emptyCandles();
    const validSeries: Partial<Record<TimeframeId, readonly Candle[]>> = {};
    const parsedCloses: Partial<Record<TimeframeId, number>> = {};

    for (const timeframe of QUALITY_TIMEFRAMES) {
      checkedTimeframeSeries += 1;
      const intervalMs = QUALITY_TIMEFRAME_MS[timeframe]!;
      try {
        const parsed = parseClosedCandles(input?.candlesByTimeframe?.[timeframe], intervalMs, now, options);
        cleanCandles[timeframe] = parsed.candles as Candle[];
        validSeries[timeframe] = parsed.candles;
        parsedCloses[timeframe] = parsed.candles[parsed.candles.length - 1]!.close;
      } catch (error) {
        const reason = (error instanceof Error ? error.message : 'KLINE_SCHEMA_INVALID') as QualityReason;
        reasons.push(reason);
        rejections.push({ symbol, timeframe, reason });
      }
    }

    const cross = checkCrossTimeframeConsistency(validSeries, now, options);
    for (const reason of cross.reasons) {
      reasons.push(reason);
      rejections.push({ symbol, reason, detail: 'cross_timeframe' });
    }

    let ticker: BookTicker | null = null;
    try {
      ticker = parseBookTicker(input?.ticker, symbol);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : 'BOOK_TICKER_INVALID') as QualityReason;
      reasons.push(reason);
      rejections.push({ symbol, reason });
    }

    let orderBook: ValidatedOrderBook | null = null;
    try {
      orderBook = parseOrderBook(normalizeOrderBookPayload(input?.orderBook), options);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : 'ORDER_BOOK_INVALID') as QualityReason;
      reasons.push(reason);
      rejections.push({ symbol, reason });
    }

    const spreadDepth = validateSpreadAndDepth(ticker, orderBook, options);
    if (!spreadDepth.ok && spreadDepth.reason) {
      reasons.push(spreadDepth.reason);
      rejections.push({ symbol, reason: spreadDepth.reason });
    }

    const ok = reasons.length === 0;
    const lastPrice = ticker && ticker.bidPrice > 0 && ticker.askPrice > 0
      ? (ticker.bidPrice + ticker.askPrice) / 2
      : 0;
    const report: SymbolQualityReport = {
      symbol,
      ok,
      reasons: [...new Set(reasons)],
      lastCloses: parsedCloses,
      dispersion: cross.dispersion,
      spreadBps: spreadDepth.spreadBps,
      depthUsd: spreadDepth.depthUsd,
    };
    reports[symbol] = report;

    // Fail-closed: simbol dengan data buruk tidak boleh memiliki candle/ticker/depth.
    symbols[symbol] = {
      symbol,
      ticker: ok ? ticker : null,
      orderBook: ok ? orderBook : null,
      candlesByTimeframe: ok ? cleanCandles : emptyCandles(),
      lastPrice: ok ? lastPrice : 0,
      updatedAt: ok ? now : 0,
      quality: report,
    };
  }

  const quality: UniverseQualityReport = {
    ok: rejections.length === 0,
    now,
    rejections,
    symbols: reports,
    checkedSymbols: Object.keys(symbols).length,
    checkedTimeframeSeries,
  };
  return {
    status: quality.ok ? 'live' : 'degraded',
    symbols,
    errors: rejections.map((item) => `${item.symbol}:${item.timeframe ?? 'universe'}:${item.reason}`),
    lastUpdated: now,
    quality,
  };
}

/** Ringkas daftar reason code yang dikenal (untuk response error handling). */
export const KNOWN_QUALITY_REASONS: ReadonlySet<string> = new Set(Object.values(QUALITY_REASONS));
