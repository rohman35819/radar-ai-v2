'use strict';

// TypeScript source for the public Exchange Hub HTTP contract.
// Compiled to lib/exchange-hub/routes.js by scripts/build-exchange.js.

type Json = Record<string, any>;
type Send = (res: any, code: number, body: Json, type?: string, extra?: Json) => void;

interface RouteDeps {
  send: Send;
  exchangeApi: { status: () => Json; account: (name: string) => Promise<Json>; market: (name: string, symbol: string | null) => Promise<Json> };
  ExchangeError: new (...args: any[]) => Error;
  orderApi: { status: () => Json; placeMarketOrder: (input: Json) => Promise<Json> };
  OrderAdapterError: new (...args: any[]) => Error;
  hasValidAdminToken: (provided: string | undefined) => boolean;
  accountLimited: (ip: string) => boolean;
  activeExchange: string;
}

const ACTIVE_EXCHANGE = 'binance';

function createExchangeHubRoutes(deps: RouteDeps) {
  const { send, exchangeApi, ExchangeError, accountLimited, activeExchange = ACTIVE_EXCHANGE, orderApi, OrderAdapterError, hasValidAdminToken } = deps;

  const deferred = (res: any, exchange: string, kind: 'account' | 'market'): boolean => {
    const isBybit = exchange === 'bybit';
    send(res, isBybit ? 403 : 404, {
      status: 'error', exchange,
      code: isBybit ? 'EXCHANGE_DEFERRED' : 'EXCHANGE_NOT_SUPPORTED',
      message: isBybit
        ? 'Bybit dinonaktifkan. Exchange Hub Season 1 hanya menggunakan Binance.'
        : 'Exchange tidak dikenal.',
    }, 'application/json', { 'cache-control': 'no-store' });
    return true;
  };

  const statusRoute = (res: any): boolean => {
    const raw = exchangeApi.status() || {};
    const binance = raw.binance || { configured: false };
    send(res, 200, {
      status: 'success',
      active_exchange: activeExchange,
      exchanges: {
        binance: { configured: Boolean(binance.configured), mode: 'read-only', products: ['spot', 'usd-m-futures'], order_adapter: orderApi.status() },
      },
    }, 'application/json', { 'cache-control': 'no-store' });
    return true;
  };

  const accountRoute = (req: any, res: any, match: RegExpMatchArray, ip: string): boolean => {
    const requested = match[1];
    if (requested !== activeExchange) return deferred(res, requested, 'account');
    if (req.method !== 'GET') return false;
    // Private account data must fail closed. IP rate limiting is not authentication.
    if (!hasValidAdminToken(req.headers['x-admin-token'])) {
      send(res, 403, { status: 'error', code: 'EXCHANGE_ACCOUNT_AUTH_REQUIRED', message: 'Autentikasi pemilik diperlukan untuk membaca data akun.' }, 'application/json', { 'cache-control': 'no-store' });
      return true;
    }
    if (accountLimited(ip)) {
      send(res, 429, {
        status: 'error', code: 'EXCHANGE_ACCOUNT_RATE_LIMITED',
        message: 'Permintaan akun Binance terlalu sering. Tunggu satu menit.',
      }, 'application/json', { 'retry-after': '60', 'cache-control': 'no-store' });
      return true;
    }
    exchangeApi.account(activeExchange).then((account) => {
      send(res, 200, { status: 'success', ...account }, 'application/json', { 'cache-control': 'no-store' });
    }).catch((error: any) => {
      const known = error instanceof ExchangeError;
      const code = known ? (error as any).code : 'EXCHANGE_INTERNAL_ERROR';
      const status = known ? (error as any).status : 502;
      const message = String(code).endsWith('_CREDENTIALS_NOT_CONFIGURED') ? 'API Key dan API Secret belum lengkap di server.' :
        code === 'EXCHANGE_TIMEOUT' ? 'Exchange tidak merespons tepat waktu.' :
        code === 'EXCHANGE_NETWORK_ERROR' ? 'Tidak dapat menjangkau exchange.' :
        code === 'EXCHANGE_RATE_LIMITED' ? 'Batas permintaan exchange tercapai. Tunggu sebelum mencoba lagi.' :
        String(code).startsWith('EXCHANGE_UPSTREAM_HTTP_') ? 'Exchange menolak permintaan. Periksa izin API dan konfigurasi IP.' :
        String(code).includes('API_ERROR_') ? 'Exchange menolak permintaan. Periksa izin read-only dan jenis akun.' :
        'Koneksi exchange gagal. Periksa konfigurasi server.';
      const headers: Json = { 'cache-control': 'no-store' };
      if (known && (error as any).retryAfterSeconds) headers['retry-after'] = String((error as any).retryAfterSeconds);
      send(res, status, { status: 'error', exchange: activeExchange, code, message }, 'application/json', headers);
    });
    return true;
  };

  const orderRoute = (req: any, res: any): boolean => {
    if (req.method !== 'POST') return false;
    if (!hasValidAdminToken(req.headers['x-admin-token'])) {
      send(res, 403, { status: 'error', code: 'ORDER_AUTH_REQUIRED' }, 'application/json', { 'cache-control': 'no-store' });
      return true;
    }
    let size = 0; const chunks: any[] = [];
    req.on('data', (chunk: any) => { size += chunk.length; if (size <= 10000) chunks.push(chunk); });
    req.on('end', async () => {
      if (size > 10000) return send(res, 413, { status: 'error', code: 'ORDER_PAYLOAD_TOO_LARGE' }, 'application/json', { 'cache-control': 'no-store' });
      let payload: Json;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
      catch { return send(res, 400, { status: 'error', code: 'INVALID_ORDER_JSON' }, 'application/json', { 'cache-control': 'no-store' }); }
      try {
        const result = await orderApi.placeMarketOrder(payload);
        return send(res, 200, { status: 'success', ...result }, 'application/json', { 'cache-control': 'no-store' });
      } catch (error: any) {
        const code = error instanceof OrderAdapterError ? error.code : 'ORDER_ADAPTER_INTERNAL_ERROR';
        const status = error instanceof OrderAdapterError ? error.status : 502;
        return send(res, status, { status: 'error', code }, 'application/json', { 'cache-control': 'no-store' });
      }
    });
    return true;
  };

  const marketRoute = (req: any, res: any, url: URL): boolean => {
    if (req.method !== 'GET') return false;
    const requested = String(url.searchParams.get('exchange') || activeExchange).toLowerCase();
    if (requested !== activeExchange) return deferred(res, requested, 'market');
    exchangeApi.market(activeExchange, url.searchParams.get('symbol')).then((market) => {
      send(res, 200, { status: 'success', ...market }, 'application/json', { 'cache-control': 'public, max-age=10' });
    }).catch((error: any) => {
      const known = error instanceof ExchangeError;
      const code = known ? (error as any).code : 'EXCHANGE_INTERNAL_ERROR';
      const status = known ? (error as any).status : 502;
      const message = code === 'INVALID_MARKET_SYMBOL' ? 'Format pair tidak valid.' :
        code === 'EXCHANGE_TIMEOUT' ? 'Exchange tidak merespons tepat waktu.' :
        code === 'EXCHANGE_NETWORK_ERROR' ? 'Tidak dapat menjangkau exchange.' :
        code === 'EXCHANGE_RATE_LIMITED' ? 'Batas permintaan exchange tercapai. Tunggu sebelum mencoba lagi.' :
        String(code).startsWith('EXCHANGE_UPSTREAM_HTTP_') ? 'Data market tidak tersedia dari exchange.' :
        'Gagal mengambil data market.';
      const headers: Json = { 'cache-control': 'no-store' };
      if (known && (error as any).retryAfterSeconds) headers['retry-after'] = String((error as any).retryAfterSeconds);
      send(res, status, { status: 'error', code, message }, 'application/json', headers);
    });
    return true;
  };

  return (req: any, res: any, url: URL, ip: string): boolean => {
    if (url.pathname === '/api/exchanges/status' && req.method === 'GET') return statusRoute(res);
    if (url.pathname === '/api/exchanges/binance/testnet/orders') return orderRoute(req, res);
    const account = url.pathname.match(/^\/api\/exchanges\/([a-z0-9-]+)\/account$/);
    if (account) return accountRoute(req, res, account, ip);
    if (url.pathname === '/api/exchanges/market') return marketRoute(req, res, url);
    return false;
  };
}

module.exports = { createExchangeHubRoutes, ACTIVE_EXCHANGE };
