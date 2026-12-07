'use strict';

// TypeScript source for the Binance-only Exchange Hub read adapter.
// Compiled to lib/exchanges.js by scripts/build-exchange.js (type erasure only).

const crypto: typeof import('crypto') = require('crypto');

type Json = Record<string, any>;
type Env = Record<string, string | undefined>;
type FetchImpl = (url: string, init?: Record<string, unknown>) => Promise<any>;

interface Credentials { key: string; secret: string }
interface ServiceOptions {
  env?: Env;
  fetchImpl?: FetchImpl;
  now?: () => number;
}

class ExchangeError extends Error {
  code: string;
  status: number;
  retryAfterSeconds: number | null;
  constructor(code: string, status: number = 502, retryAfterSeconds: number | null = null) {
    super(code);
    this.name = 'ExchangeError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = Number.isFinite(retryAfterSeconds as number) && (retryAfterSeconds as number) > 0
      ? Math.ceil(retryAfterSeconds as number) : null;
  }
}

const number = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const cleanBase = (value: string | undefined, fallback: string): string => String(value || fallback).replace(/\/+$/, '');

function createExchangeService({ env = process.env as Env, fetchImpl = globalThis.fetch as FetchImpl, now = Date.now }: ServiceOptions = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');

  const read = (name: string, fallback: string = ''): string =>
    env[name] === undefined || env[name] === '' ? fallback : String(env[name]);
  const credentials = (name: string): Credentials => ({
    key: read(name + '_API_KEY') || read(name + '_KEY'),
    secret: read(name + '_API_SECRET') || read(name + '_SECRET_KEY') || read(name + '_SECRET'),
  });
  const configured = (name: string): boolean => {
    const c = credentials(name);
    return Boolean(c.key && c.secret);
  };
  const accountIdentity = (apiKey: string): Json => {
    const label = read('BINANCE_ACCOUNT_LABEL').trim();
    return {
      display_name: label || 'Akun Binance',
      key_fingerprint: crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 10).toUpperCase(),
      label_configured: Boolean(label),
    };
  };
  const status = (): Json => ({
    binance: { configured: configured('BINANCE'), mode: 'read-only', products: ['spot', 'usd-m-futures'] },
  });

  const retryAfterSeconds = (response: any, fallback: number | null = null): number | null => {
    const header = response && typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null;
    const headerValue = Number(header);
    if (Number.isFinite(headerValue) && headerValue > 0) return headerValue;
    const reset = response && typeof response.headers?.get === 'function' ? response.headers.get('x-bapi-limit-reset-timestamp') : null;
    const resetDelay = (Number(reset) - now()) / 1000;
    return Number.isFinite(resetDelay) && resetDelay > 0 ? resetDelay : fallback;
  };

  async function request(url: string, options: Record<string, unknown>): Promise<Json> {
    let response: any;
    try {
      response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(10000) });
    } catch (error: any) {
      if (error && error.name === 'TimeoutError') throw new ExchangeError('EXCHANGE_TIMEOUT', 504);
      throw new ExchangeError('EXCHANGE_NETWORK_ERROR', 502);
    }
    let body: Json;
    try { body = await response.json(); }
    catch { throw new ExchangeError('EXCHANGE_INVALID_RESPONSE', 502); }
    const upstreamMessage = String(body && (body.retMsg || body.msg) || '');
    const ipRateLimit = response.status === 403 && /access too frequent|ip rate limit/i.test(upstreamMessage);
    const apiRateLimit = body && (body.code === -1003 || body.retCode === 10006 || body.retCode === 10429);
    if (response.status === 429 || response.status === 418 || ipRateLimit || apiRateLimit) {
      throw new ExchangeError('EXCHANGE_RATE_LIMITED', 429, retryAfterSeconds(response, ipRateLimit ? 600 : null));
    }
    if (!response.ok) throw new ExchangeError('EXCHANGE_UPSTREAM_HTTP_' + response.status, 502);
    return body;
  }

  async function binanceAccount(): Promise<Json> {
    const c = credentials('BINANCE');
    if (!c.key || !c.secret) throw new ExchangeError('BINANCE_CREDENTIALS_NOT_CONFIGURED', 409);
    const spotBase = cleanBase(read('BINANCE_API_BASE'), 'https://api.binance.com');
    const futuresBase = cleanBase(read('BINANCE_FUTURES_BASE'), 'https://fapi.binance.com');

    const signedGet = async (base: string, pathname: string, params: Json = {}): Promise<Json> => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) query.set(key, String(value));
      query.set('recvWindow', '5000');
      query.set('timestamp', String(now()));
      const unsigned = query.toString();
      const signature = crypto.createHmac('sha256', c.secret).update(unsigned).digest('hex');
      const body = await request(base + pathname + '?' + unsigned + '&signature=' + signature, {
        method: 'GET', headers: { 'X-MBX-APIKEY': c.key, accept: 'application/json' },
      });
      if (body && typeof body.code === 'number' && body.code < 0) {
        throw new ExchangeError('BINANCE_API_ERROR_' + Math.abs(body.code), 502);
      }
      return body;
    };

    const [spotResult, futuresResult, positionsResult, openOrdersResult, permissionsResult] = await Promise.allSettled([
      signedGet(spotBase, '/api/v3/account'),
      signedGet(futuresBase, '/fapi/v2/account'),
      signedGet(futuresBase, '/fapi/v2/positionRisk'),
      signedGet(futuresBase, '/fapi/v1/openOrders'),
      signedGet(spotBase, '/sapi/v1/account/apiRestrictions'),
    ]);
    if (spotResult.status === 'rejected') throw spotResult.reason;
    const spot: Json = spotResult.value;
    if (!spot || !Array.isArray(spot.balances)) throw new ExchangeError('BINANCE_INVALID_SPOT_RESPONSE', 502);
    const futures: Json | null = futuresResult.status === 'fulfilled' ? futuresResult.value : null;
    const rawPositions: Json[] = positionsResult.status === 'fulfilled' && Array.isArray(positionsResult.value)
      ? positionsResult.value : [];
    const rawOpenOrders: Json[] = openOrdersResult.status === 'fulfilled' && Array.isArray(openOrdersResult.value)
      ? openOrdersResult.value : [];
    const protectionOrders = rawOpenOrders.filter((order: Json) =>
      ['STOP', 'STOP_MARKET', 'TAKE_PROFIT', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'].includes(String(order.type || '').toUpperCase())
    ).map((order: Json) => ({
      symbol: String(order.symbol || ''), order_id: String(order.orderId || ''),
      type: String(order.type || ''), side: String(order.side || ''),
      stop_price: number(order.stopPrice), status: String(order.status || ''),
      reduce_only: Boolean(order.reduceOnly), close_position: Boolean(order.closePosition),
      position_side: String(order.positionSide || 'BOTH'),
    }));

    const balances = (Array.isArray(spot.balances) ? spot.balances as Json[] : []).map((item: Json) => ({
      asset: String(item.asset || ''),
      free: number(item.free),
      locked: number(item.locked),
      total: number(item.free) + number(item.locked),
    })).filter((item: Json) => item.asset && item.total > 0).slice(0, 40);

    const positions = rawPositions.map((item: Json) => {
      const size = Math.abs(number(item.positionAmt));
      const leverage = number(item.leverage);
      const notional = Math.abs(number(item.notional));
      const initialMargin = number(item.positionInitialMargin) || (leverage > 0 ? notional / leverage : 0);
      const unrealizedPnl = number(item.unRealizedProfit);
      return {
        symbol: String(item.symbol || ''),
        side: number(item.positionAmt) > 0 ? 'LONG' : number(item.positionAmt) < 0 ? 'SHORT' : 'FLAT',
        size,
        entry_price: number(item.entryPrice),
        mark_price: number(item.markPrice),
        unrealized_pnl: unrealizedPnl,
        roi_pct: initialMargin > 0 ? (unrealizedPnl / initialMargin) * 100 : null,
        margin_usdt: initialMargin,
        notional_usdt: notional,
        liquidation_price: number(item.liquidationPrice) || null,
        leverage,
        margin_type: String(item.marginType || ''),
        isolated: Boolean(item.isolated),
      };
    }).filter((item: Json) => item.size > 0).slice(0, 50);

    const rawPermissions: Json | null = permissionsResult.status === 'fulfilled' ? permissionsResult.value : null;
    const permissionsAvailable = Boolean(rawPermissions &&
      typeof rawPermissions.enableSpotAndMarginTrading === 'boolean' &&
      typeof rawPermissions.enableFutures === 'boolean');
    const apiPermissions: Json = permissionsAvailable ? {
      available: true,
      spot_trading: rawPermissions.enableSpotAndMarginTrading,
      futures_trading: rawPermissions.enableFutures,
      withdrawals: Boolean(rawPermissions.enableWithdrawals),
      internal_transfer: Boolean(rawPermissions.enableInternalTransfer),
      universal_transfer: Boolean(rawPermissions.permitsUniversalTransfer),
    } : { available: false, error: 'API_PERMISSION_READ_UNAVAILABLE' };

    return {
      exchange: 'binance', connected: true, checked_at: new Date(now()).toISOString(),
      account: {
        identity: accountIdentity(c.key),
        api_permissions: apiPermissions,
        spot: { can_trade: Boolean(spot.canTrade), balances },
        futures: futures ? {
          available: true,
          can_trade: Boolean(futures.canTrade),
          wallet_balance: number(futures.totalWalletBalance),
          available_balance: number(futures.availableBalance),
          unrealized_pnl: number(futures.totalUnrealizedProfit),
          positions_available: positionsResult.status === 'fulfilled' && Array.isArray(positionsResult.value),
          positions_error: positionsResult.status === 'rejected' ? 'FUTURES_POSITIONS_READ_UNAVAILABLE' : null,
          positions,
          protection_orders_available: openOrdersResult.status === 'fulfilled' && Array.isArray(openOrdersResult.value),
          protection_orders_error: openOrdersResult.status === 'rejected' ? 'FUTURES_OPEN_ORDERS_READ_UNAVAILABLE' : null,
          protection_orders: protectionOrders,
        } : { available: false, error: 'FUTURES_READ_UNAVAILABLE', positions: [], positions_available: false, positions_error: 'FUTURES_READ_UNAVAILABLE', protection_orders_available: false, protection_orders: [] },
      },
    };
  }

  async function market(exchange: unknown, symbol: unknown): Promise<Json> {
    const name = String(exchange || '').toLowerCase();
    const pair = String(symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{3,24}$/.test(pair)) throw new ExchangeError('INVALID_MARKET_SYMBOL', 400);
    if (name !== 'binance') throw new ExchangeError('EXCHANGE_NOT_SUPPORTED', 404);

    const spotBase = cleanBase(read('BINANCE_API_BASE'), 'https://api.binance.com');
    const futuresBase = cleanBase(read('BINANCE_FUTURES_BASE'), 'https://fapi.binance.com');
    const [spotResult, futuresResult] = await Promise.allSettled([
      request(spotBase + '/api/v3/ticker/24hr?symbol=' + encodeURIComponent(pair), { method: 'GET', headers: { accept: 'application/json' } }),
      request(futuresBase + '/fapi/v1/ticker/24hr?symbol=' + encodeURIComponent(pair), { method: 'GET', headers: { accept: 'application/json' } }),
    ]);
    if (spotResult.status === 'rejected') throw spotResult.reason;
    const normalize = (item: Json): Json => ({
      last_price: number(item.lastPrice),
      change_pct: number(item.priceChangePercent),
      high_24h: number(item.highPrice),
      low_24h: number(item.lowPrice),
      quote_volume_24h: number(item.quoteVolume),
    });
    return {
      exchange: name, symbol: pair, checked_at: new Date(now()).toISOString(),
      spot: normalize(spotResult.value),
      futures: futuresResult.status === 'fulfilled' ? normalize(futuresResult.value) : null,
    };
  }

  async function account(exchange: unknown): Promise<Json> {
    const name = String(exchange || '').toLowerCase();
    if (name === 'binance') return binanceAccount();
    throw new ExchangeError('EXCHANGE_NOT_SUPPORTED', 404);
  }

  return { status, account, market };
}

module.exports = { createExchangeService, ExchangeError };
