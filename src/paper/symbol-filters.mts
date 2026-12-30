/**
 * Parse public Binance USD-M `exchangeInfo` into canonical SymbolFilters.
 *
 * Pure/offline, read-only, no credentials and no order path. Used by the
 * disposable ICT→Quant→Paper cycle driver so entry sizing and signal tick
 * rounding come from real public exchange metadata instead of hardcoded values.
 */
import type { SymbolFilters } from '../protection/contracts.mts';

export interface PublicSymbolFilters {
  readonly filters: SymbolFilters;
  readonly tickSize: string;
  readonly status: string;
  readonly contractType: string;
  readonly quoteAsset: string;
}

export function publicExchangeInfoUrl(proxyBase: string, symbol: string): string {
  if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) throw new Error('SYMBOL_INVALID');
  const base = String(proxyBase || '').replace(/\/$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('PROXY_URL_INVALID');
  return `${base}/api/quant/binance?path=${encodeURIComponent('/fapi/v1/exchangeInfo')}&symbol=${symbol}`;
}

function positiveDecimal(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const num = Number(text);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function nonNegativeDecimal(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const num = Number(text);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

/** Fail-closed parser for public `/fapi/v1/exchangeInfo?symbol=...` payloads. */
export function parsePublicExchangeInfoFilters(payload: unknown, symbol: string): PublicSymbolFilters {
  if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) throw new Error('SYMBOL_INVALID');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('EXCHANGEINFO_SCHEMA_INVALID');
  const symbols = (payload as Record<string, unknown>).symbols;
  if (!Array.isArray(symbols)) throw new Error('EXCHANGEINFO_SCHEMA_INVALID');
  const row = symbols.find((item: unknown): boolean =>
    Boolean(item) && typeof item === 'object' && (item as Record<string, unknown>).symbol === symbol) as
    | Record<string, unknown> | undefined;
  if (!row) throw new Error('SYMBOL_FILTER_MISSING');
  const status = String(row.status ?? '');
  const contractType = String(row.contractType ?? '');
  const quoteAsset = String(row.quoteAsset ?? '');
  if (status !== 'TRADING' || contractType !== 'PERPETUAL' || quoteAsset !== 'USDT') {
    throw new Error('SYMBOL_NOT_TRADING');
  }
  const list = row.filters;
  if (!Array.isArray(list)) throw new Error('EXCHANGEINFO_SCHEMA_INVALID');
  const find = (name: string): Record<string, unknown> => {
    const item = list.find((f: unknown): boolean =>
      Boolean(f) && typeof f === 'object' && (f as Record<string, unknown>).filterType === name);
    return item && typeof item === 'object' ? item as Record<string, unknown> : {};
  };
  const price = find('PRICE_FILTER');
  const lot = find('LOT_SIZE');
  const notional = find('MIN_NOTIONAL');
  const notionalFallback = find('NOTIONAL');
  const tickRaw = price.tickSize;
  const tickSize = positiveDecimal(tickRaw) !== null && typeof tickRaw === 'string' ? tickRaw : null;
  const tick_size = positiveDecimal(tickRaw);
  const step_size = positiveDecimal(lot.stepSize);
  const min_quantity = positiveDecimal(lot.minQty);
  const max_quantity = positiveDecimal(lot.maxQty);
  const min_notional = nonNegativeDecimal(notional.notional ?? notional.minNotional
    ?? notionalFallback.notional ?? notionalFallback.minNotional);
  if (tickSize === null || tick_size === null || step_size === null
    || min_quantity === null || max_quantity === null || min_notional === null) {
    throw new Error('SYMBOL_FILTER_VALUE_INVALID');
  }
  return {
    filters: { tick_size, step_size, min_quantity, max_quantity, min_notional },
    tickSize, status, contractType, quoteAsset,
  };
}
