'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ingest = require('./lib/ingest');
const { createExchangeService, ExchangeError } = require('./lib/exchanges');
const sources = require('./lib/sources');
const { createSolscanService, SolscanError } = require('./lib/solscan');
const { createMarketIntelligenceService } = require('./lib/market-intelligence');
const { createIctScannerService } = require('./lib/ict-scanner');
const { createDerivativesService } = require('./lib/derivatives');
const { calculateOptionGreeks } = require('./lib/options-greeks');
const { calculateQuantModel } = require('./lib/quant-models');
const { buildPublicFuturesRequest } = require('./lib/quant-binance-proxy');
const { createDexScreenerService } = require('./lib/dexscreener');
const { createGoPlusService } = require('./lib/goplus');
const { analyzeMarket } = require('./lib/ai/gemini');
const { runGroup } = require('./lib/ai/group');
const { runWorkspaceReview } = require('./lib/ai/workspace');
const { emptyUsageState, recordProviderUsage, getProviderUsageSnapshot } = require('./lib/ai/usage');
const { getAIRequestQueueSnapshot } = require('./lib/ai/request-queue');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PUB = path.join(__dirname, 'public');

function resolveClientIp(req, trustedProxyHops = 0) {
  const socketIp = String(req.socket?.remoteAddress || 'unknown');
  const hops = Number.isInteger(trustedProxyHops) ? Math.max(0, trustedProxyHops) : 0;
  if (!hops) return socketIp;
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',').map((value) => value.trim()).filter(Boolean);
  const clientIndex = forwarded.length - hops;
  return clientIndex >= 0 ? forwarded[clientIndex] : socketIp;
}

function createRateLimiter({ limit = 60, windowMs = 60000, maxKeys = 5000, sweepIntervalMs = 10000, now = Date.now } = {}) {
  const hits = new Map();
  let lastSweep = 0;
  return (key) => {
    const current = now();
    if (!hits.has(key) && hits.size >= maxKeys && current - lastSweep >= sweepIntervalMs) {
      for (const [candidate, timestamps] of hits) {
        const active = timestamps.filter((timestamp) => current - timestamp < windowMs);
        if (active.length) hits.set(candidate, active);
        else hits.delete(candidate);
      }
      lastSweep = current;
    }
    // Fail closed for new identities when the bounded table is full; never clear active limits.
    if (!hits.has(key) && hits.size >= maxKeys) return true;
    const timestamps = (hits.get(key) || []).filter((timestamp) => current - timestamp < windowMs);
    timestamps.push(current);
    hits.set(key, timestamps);
    return timestamps.length > limit;
  };
}

function createApp({ cfg = ingest.loadConfig(), src = sources, state, exchangeService, exchangeAccessToken, solscanService, marketIntelligenceService, derivativesService, dexScreenerService, goPlusService, ictScannerService } = {}) {
  const exchangeApi = exchangeService || createExchangeService();
  const solscanApi = solscanService || createSolscanService();
  const marketIntelligence = marketIntelligenceService || createMarketIntelligenceService({ apiKey: cfg.cgKey });
  const ictScanner = ictScannerService || createIctScannerService();
  const derivatives = derivativesService || createDerivativesService();
  const dexScreener = dexScreenerService || createDexScreenerService();
  
  const matchesToken = (expectedValue, provided) => {
    if (!expectedValue || typeof provided !== 'string') return false;
    const expected = Buffer.from(String(expectedValue));
    const actual = Buffer.from(provided);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  };
  const privateExchangeToken = String(exchangeAccessToken !== undefined ? exchangeAccessToken : (process.env.EXCHANGE_ACCESS_TOKEN || cfg.adminToken || ''));
  const hasValidExchangeToken = (provided) => matchesToken(privateExchangeToken, provided);
  const hasValidAdminToken = (provided) => matchesToken(cfg.adminToken, provided);
  const remoteStorage = Boolean(process.env.SUPABASE_URL || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY);
  const st = state || (remoteStorage ? ingest.emptyState() : ingest.load(cfg));
  let storageChecked = false;
  let storageErrorCode = null;
  let saveQueue = Promise.resolve();
  const persistState = () => {
    const snapshot = JSON.parse(JSON.stringify(st));
    saveQueue = saveQueue.then(() => ingest.saveAsync(cfg, snapshot)).then(() => {
      storageChecked = true; storageErrorCode = null;
    }).catch((error) => {
      storageChecked = true;
      storageErrorCode = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'STORAGE_WRITE_FAILED';
      console.error('storage write error', storageErrorCode);
      return false;
    });
    return saveQueue;
  };
  const ready = remoteStorage && !state
    ? ingest.loadAsync(cfg).then((loaded) => {
      Object.assign(st, loaded);
      st.goplusUsage = Object.assign(st.goplusUsage || {}, loaded.goplusUsage || {});
      st.aiUsage = Object.assign(st.aiUsage || emptyUsageState(), loaded.aiUsage || {});
      storageChecked = true; storageErrorCode = null;
      return st;
    }).catch((error) => {
      storageChecked = true;
      storageErrorCode = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'STORAGE_READ_FAILED';
      console.error('storage initialization error', storageErrorCode);
      throw error;
    })
    : Promise.resolve(st);
  st.goplusUsage = st.goplusUsage && typeof st.goplusUsage === 'object' ? st.goplusUsage : { day: null, month: null, day_count: 0, month_count: 0 };
  st.aiUsage = st.aiUsage && typeof st.aiUsage === 'object' ? st.aiUsage : emptyUsageState();
  const recordAIUsage = (event) => {
    recordProviderUsage(st.aiUsage, event?.provider, event);
    persistState();
  };
  const goPlus = goPlusService || createGoPlusService({ appKey: process.env.GOPLUS_APP_KEY || '', appSecret: process.env.GOPLUS_APP_SECRET || '', accessToken: process.env.GOPLUS_ACCESS_TOKEN || '', usageState: st.goplusUsage, onUsage: persistState });
  let busy = null;
  let aiBusy = null;
  let aiTimer = null;
  let workspaceBusy = null;
  let workspaceTimer = null;
  const workspaceHour = Math.max(0, Math.min(23, Number(process.env.AI_WORKSPACE_HOUR || 10)));
  const reportHour = Math.max(0, Math.min(23, Number(process.env.AI_REPORT_HOUR || 9)));
  const limited = createRateLimiter({ limit: 60, windowMs: 60000, maxKeys: 5000 });
  const solscanLimited = createRateLimiter({ limit: 10, windowMs: 60000, maxKeys: 1000 });
  const ictScannerLimited = createRateLimiter({ limit: 2, windowMs: 60000, maxKeys: 1000 });
  const dexScreenerGlobalLimited = createRateLimiter({ limit: 240, windowMs: 60000, maxKeys: 1000 });
  const dexScreenerLimited = createRateLimiter({ limit: 30, windowMs: 60000, maxKeys: 1000 });
  const goPlusLimited = createRateLimiter({ limit: 5, windowMs: 60000, maxKeys: 1000 });
  const doRefresh = () => (busy = busy || ingest.refresh(st, cfg, src)
    .then((result) => { storageChecked = true; storageErrorCode = null; return result; })
    .catch((error) => {
      storageChecked = true;
      storageErrorCode = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'STORAGE_WRITE_FAILED';
      console.error('refresh error', String(error.message || error).slice(0, 160));
    })
    .finally(() => { busy = null; }));

  const workspaceContext = () => ({
    market: { token_count: st.tokens.length, symbols: st.tokens.slice(0, 12).map((t) => t.symbol), stale: !st.lastOk || Date.now() - Date.parse(st.lastOk) > cfg.refreshMs * 3 },
    sources: Object.fromEntries(Object.entries(st.health || {}).map(([k, v]) => [k, { ok: Boolean(v.ok), error: v.ok ? null : String(v.error || '').slice(0, 100) }])),
    dashboard_sections: ['Screener', 'Watchlist', 'Berita', 'Unlock', 'Alert', 'Grup AI'],
    recent_group_summary: st.aiGroup?.last?.final?.summary || null
  });
  const runWorkspace = () => {
    if (workspaceBusy) return workspaceBusy;
    workspaceBusy = runWorkspaceReview(workspaceContext(), { onUsage: recordAIUsage })
      .then((result) => { st.aiWorkspace = { ...(st.aiWorkspace || {}), last: result }; persistState(); return result; })
      .catch((e) => { console.error('AI workspace error', String(e.message || e).slice(0, 160)); return null; })
      .finally(() => { workspaceBusy = null; });
    return workspaceBusy;
  };

  const send = (res, code, body, type = 'application/json', extra = {}) => {
    res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' https://zhvznjcsxrtybqcpbryu.supabase.co; frame-ancestors 'none'",
      ...(cfg.corsOrigin ? { 'access-control-allow-origin': cfg.corsOrigin, vary: 'Origin' } : {}), ...extra });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };

  const server = http.createServer((req, res) => {
    try {
      const ip = resolveClientIp(req, cfg.trustedProxyHops);
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/api/')) {
        if (limited(ip)) return send(res, 429, { status: 'error', message: 'Terlalu banyak permintaan' }, 'application/json', { 'retry-after': '60' });
        if (url.pathname === '/api/ict-scanner' && req.method === 'GET') {
          if (ictScannerLimited(ip)) return send(res, 429, { status: 'error', code: 'ICT_SCANNER_RATE_LIMITED', message: 'Scanner dibatasi agar kuota publik Binance tetap aman. Coba lagi sebentar.' }, 'application/json', { 'retry-after': '60', 'cache-control': 'no-store' });
          const rawLimit = url.searchParams.get('limit');
          const limit = rawLimit === null ? undefined : Number(rawLimit);
          if (limit !== undefined && (!Number.isInteger(limit) || limit < 10 || limit > 100)) {
            return send(res, 400, { status: 'error', code: 'INVALID_ICT_SCANNER_LIMIT', message: 'Batas scanner harus 10 sampai 100 pair.' }, 'application/json', { 'cache-control': 'no-store' });
          }
          const rawTimeframes = url.searchParams.get('timeframes');
          const timeframes = rawTimeframes === null ? undefined : rawTimeframes.split(',').map((value) => value.trim());
          if (timeframes && (!timeframes.length || timeframes.length > 6 || timeframes.some((value) => !['5m', '15m', '1h', '4h', '1d', '1w'].includes(value)))) {
            return send(res, 400, { status: 'error', code: 'INVALID_ICT_TIMEFRAME', message: 'Timeframe yang didukung: 5m, 15m, 1h, 4h, 1d, 1w.' }, 'application/json', { 'cache-control': 'no-store' });
          }
          ictScanner.scan({ limit, timeframes }).then((payload) => {
            send(res, 200, payload, 'application/json', { 'cache-control': 'private, max-age=60' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'ICT_SCANNER_UPSTREAM_ERROR';
            const status = Number.isInteger(error.status) ? error.status : 502;
            send(res, status, { status: 'error', code, message: code === 'BINANCE_FUTURES_HTTP_429' ? 'Binance membatasi request sementara. Tunggu sebelum memindai ulang.' : 'Data ICT Scanner dari Binance Futures belum tersedia.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname.startsWith('/api/solscan/')) {
          if (solscanLimited(ip)) return send(res, 429, { status: 'error', code: 'SOLSCAN_LOCAL_RATE_LIMITED', message: 'Terlalu banyak permintaan Solscan. Tunggu sebentar.' }, 'application/json', { 'retry-after': '60', 'cache-control': 'no-store' });
          if (url.pathname === '/api/solscan/overview' && req.method === 'GET') {
            solscanApi.overview().then((overview) => {
              send(res, overview.configured ? 200 : 503, overview, 'application/json', { 'cache-control': 'no-store' });
            }).catch(() => send(res, 502, { configured: true, ok: false, code: 'SOLSCAN_UNAVAILABLE' }, 'application/json', { 'cache-control': 'no-store' }));
            return;
          }
          if (url.pathname === '/api/solscan/wallet' && req.method === 'GET') {
            solscanApi.wallet(url.searchParams.get('address')).then((wallet) => {
              send(res, 200, wallet, 'application/json', { 'cache-control': 'no-store' });
            }).catch((error) => {
              const known = error instanceof SolscanError;
              const code = known ? error.code : 'SOLSCAN_REQUEST_FAILED';
              const status = known ? error.status : 502;
              const messages = {
                INVALID_SOLANA_ADDRESS: 'Alamat Solana tidak valid. Periksa format base58.',
                SOLSCAN_API_KEY_NOT_CONFIGURED: 'SOLSCAN_API_KEY belum dikonfigurasi di server.',
                SOLSCAN_AUTH_FAILED: 'Solscan menolak API key. Periksa key dan status aktivasi.',
                SOLSCAN_PLAN_ACCESS_DENIED: 'Paket Solscan tidak memiliki akses ke endpoint ini.',
                SOLSCAN_RATE_LIMITED: 'Batas permintaan Solscan tercapai.',
                SOLSCAN_TIMEOUT: 'Solscan tidak merespons tepat waktu.',
                SOLSCAN_NETWORK_ERROR: 'Server tidak dapat menjangkau Solscan.'
              };
              send(res, status, { status: 'error', code, message: messages[code] || 'Permintaan wallet ke Solscan gagal.' }, 'application/json', { 'cache-control': 'no-store' });
            });
            return;
          }
          return send(res, 404, { status: 'error', code: 'SOLSCAN_ROUTE_NOT_FOUND' }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/exchanges/status' && req.method === 'GET') {
          return send(res, 200, { status: 'success', exchanges: exchangeApi.status(), access_configured: Boolean(privateExchangeToken) }, 'application/json', { 'cache-control': 'no-store' });
        }
        const exchangeAccount = url.pathname.match(/^\/api\/exchanges\/(binance|bybit)\/account$/);
        if (exchangeAccount && req.method === 'GET') {
          if (!privateExchangeToken) return send(res, 503, { status: 'error', code: 'EXCHANGE_ACCESS_NOT_CONFIGURED', message: 'Akses privat Exchange Hub belum dikonfigurasi di server.' }, 'application/json', { 'cache-control': 'no-store' });
          if (!hasValidExchangeToken(req.headers['x-exchange-access-token'])) return send(res, 401, { status: 'error', code: 'EXCHANGE_ACCESS_DENIED', message: 'Token akses Exchange Hub tidak valid.' }, 'application/json', { 'cache-control': 'no-store' });
          exchangeApi.account(exchangeAccount[1]).then((account) => {
            send(res, 200, { status: 'success', ...account }, 'application/json', { 'cache-control': 'no-store' });
          }).catch((error) => {
            const known = error instanceof ExchangeError;
            const code = known ? error.code : 'EXCHANGE_INTERNAL_ERROR';
            const status = known ? error.status : 502;
            const message = code.endsWith('_CREDENTIALS_NOT_CONFIGURED') ? 'API Key dan API Secret belum lengkap di server.' :
              code === 'EXCHANGE_TIMEOUT' ? 'Exchange tidak merespons tepat waktu.' :
              code === 'EXCHANGE_NETWORK_ERROR' ? 'Tidak dapat menjangkau exchange.' :
              code === 'EXCHANGE_RATE_LIMITED' ? 'Batas permintaan exchange tercapai. Tunggu sebelum mencoba lagi.' :
              code.startsWith('EXCHANGE_UPSTREAM_HTTP_') ? 'Exchange menolak permintaan. Periksa izin API dan konfigurasi IP.' :
              code.includes('API_ERROR_') ? 'Exchange menolak permintaan. Periksa izin read-only dan jenis akun.' :
              'Koneksi exchange gagal. Periksa konfigurasi server.';
            const headers = { 'cache-control': 'no-store' };
            if (known && error.retryAfterSeconds) headers['retry-after'] = String(error.retryAfterSeconds);
            send(res, status, { status: 'error', exchange: exchangeAccount[1], code, message }, 'application/json', headers);
          });
          return;
        }
        if (url.pathname === '/api/exchanges/market' && req.method === 'GET') {
          exchangeApi.market(url.searchParams.get('exchange'), url.searchParams.get('symbol')).then((market) => {
            send(res, 200, { status: 'success', ...market }, 'application/json', { 'cache-control': 'public, max-age=10' });
          }).catch((error) => {
            const known = error instanceof ExchangeError;
            const code = known ? error.code : 'EXCHANGE_INTERNAL_ERROR';
            const status = known ? error.status : 502;
            const message = code === 'INVALID_MARKET_SYMBOL' ? 'Format pair tidak valid.' :
              code === 'EXCHANGE_TIMEOUT' ? 'Exchange tidak merespons tepat waktu.' :
              code === 'EXCHANGE_NETWORK_ERROR' ? 'Tidak dapat menjangkau exchange.' :
              code === 'EXCHANGE_RATE_LIMITED' ? 'Batas permintaan exchange tercapai. Tunggu sebelum mencoba lagi.' :
              code.startsWith('EXCHANGE_UPSTREAM_HTTP_') ? 'Data market tidak tersedia dari exchange.' :
              'Gagal mengambil data market.';
            const headers = { 'cache-control': 'no-store' };
            if (known && error.retryAfterSeconds) headers['retry-after'] = String(error.retryAfterSeconds);
            send(res, status, { status: 'error', code, message }, 'application/json', headers);
          });
          return;
        }
        if (url.pathname === '/api/market-intelligence' && req.method === 'GET') {
          marketIntelligence.dashboard().then((payload) => {
            const status = payload.status === 'error' ? 502 : 200;
            send(res, status, payload, 'application/json', { 'cache-control': 'private, max-age=60' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'COINGECKO_UPSTREAM_ERROR';
            send(res, 502, { status: 'error', code, message: 'Data Market Intelligence tidak dapat dimuat dari CoinGecko.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/market-intelligence/exchange-tickers' && req.method === 'GET') {
          marketIntelligence.exchangeTickers(url.searchParams.get('exchange')).then((payload) => {
            send(res, 200, payload, 'application/json', { 'cache-control': 'private, max-age=300' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'COINGECKO_UPSTREAM_ERROR';
            const status = Number.isInteger(error.status) ? error.status : 502;
            send(res, status, { status: 'error', code, message: code.startsWith('INVALID_') ? 'ID exchange tidak valid.' : 'Data trading pairs exchange tidak tersedia.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/market-intelligence/derivatives' && req.method === 'GET') {
          derivatives.snapshot(url.searchParams.get('symbol')).then((payload) => {
            const status = payload.status === 'error' ? 502 : 200;
            send(res, status, payload, 'application/json', { 'cache-control': 'private, max-age=60' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'BINANCE_FUTURES_UPSTREAM_ERROR';
            const status = Number.isInteger(error.status) ? error.status : 502;
            send(res, status, { status: 'error', code, message: code === 'INVALID_FUTURES_SYMBOL' ? 'Gunakan pair USDT Futures yang valid, misalnya BTCUSDT.' : code === 'BINANCE_FUTURES_BUSY' ? 'Antrean Binance Futures sedang penuh; coba lagi sebentar.' : 'Data derivatives Binance Futures tidak tersedia.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/market-intelligence/dexscreener' && req.method === 'GET') {
          if (dexScreenerGlobalLimited('global') || dexScreenerLimited(ip)) return send(res, 429, { status: 'error', code: 'DEXSCREENER_LOCAL_RATE_LIMITED', message: 'Validasi DEX terlalu sering. Tunggu satu menit.' }, 'application/json', { 'retry-after': '60', 'cache-control': 'no-store' });
          dexScreener.validate({ networkId: url.searchParams.get('network'), tokenAddress: url.searchParams.get('token'), poolAddress: url.searchParams.get('pool') }).then((payload) => {
            send(res, 200, payload, 'application/json', { 'cache-control': 'private, max-age=60' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'DEXSCREENER_UPSTREAM_ERROR';
            const status = Number.isInteger(error.status) ? error.status : 502;
            send(res, status, { status: 'error', code, message: code === 'DEXSCREENER_BUSY' ? 'Validasi DEX sedang sibuk; coba lagi sebentar.' : code.startsWith('DEXSCREENER_INVALID_') || code === 'DEXSCREENER_UNSUPPORTED_NETWORK' ? 'Jaringan atau alamat token tidak valid/tidak didukung.' : 'Validasi DEX Screener belum tersedia.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/market-intelligence/goplus' && req.method === 'GET') {
          if (goPlusLimited('global') || goPlusLimited(ip)) return send(res, 429, { status: 'error', code: 'GOPLUS_LOCAL_RATE_LIMITED', message: 'Audit GoPlus dibatasi untuk menjaga kuota gratis.' }, 'application/json', { 'retry-after': '60', 'cache-control': 'no-store' });
          goPlus.security({ networkId: url.searchParams.get('network'), tokenAddress: url.searchParams.get('token') }).then((payload) => {
            send(res, 200, payload, 'application/json', { 'cache-control': 'private, max-age=60' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'GOPLUS_UPSTREAM_ERROR';
            const status = Number.isInteger(error.status) ? error.status : 502;
            send(res, status, { status: 'error', code, message: code === 'GOPLUS_NOT_CONFIGURED' ? 'GoPlus gratis tersedia, tetapi kredensial Console belum dikonfigurasi di server.' : code === 'GOPLUS_BUSY' ? 'Antrean GoPlus sedang penuh; coba lagi sebentar.' : code === 'GOPLUS_FREE_QUOTA_DAILY' ? 'Batas kuota gratis GoPlus untuk hari ini tercapai.' : code === 'GOPLUS_FREE_QUOTA_MONTHLY' ? 'Batas kuota gratis GoPlus untuk bulan ini tercapai.' : code === 'GOPLUS_LOCAL_RATE_LIMITED' || code === 'GOPLUS_RATE_LIMITED' ? 'Batas request GoPlus per menit tercapai; coba lagi nanti.' : code.startsWith('GOPLUS_INVALID_') || code === 'GOPLUS_UNSUPPORTED_NETWORK' ? 'Jaringan atau alamat token tidak valid/tidak didukung GoPlus.' : 'Data keamanan GoPlus belum tersedia.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/market-intelligence/chart' && req.method === 'GET') {
          marketIntelligence.chart(url.searchParams.get('coin'), url.searchParams.get('days') || '7').then((payload) => {
            send(res, 200, payload, 'application/json', { 'cache-control': 'private, max-age=300' });
          }).catch((error) => {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'COINGECKO_UPSTREAM_ERROR';
            const status = Number.isInteger(error.status) ? error.status : 502;
            send(res, status, { status: 'error', code, message: code.startsWith('INVALID_') ? 'Parameter grafik tidak valid.' : 'Data historis CoinGecko tidak tersedia.' }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/quant/greeks' && req.method === 'GET') {
          const numericFields = ['spot', 'strike', 'timeToExpiryYears', 'volatility'];
          const input = {};
          for (const field of numericFields) {
            const raw = url.searchParams.get(field);
            if (raw === null || raw.trim() === '') {
              return send(res, 400, { status: 'error', code: 'INVALID_GREEKS_INPUT', message: 'Input Greeks belum lengkap.' }, 'application/json', { 'cache-control': 'no-store' });
            }
            input[field] = Number(raw);
            if (!Number.isFinite(input[field])) {
              return send(res, 400, { status: 'error', code: 'INVALID_GREEKS_INPUT', message: 'Input Greeks harus berupa angka finite.' }, 'application/json', { 'cache-control': 'no-store' });
            }
          }
          input.riskFreeRate = Number(url.searchParams.get('riskFreeRate') || 0);
          input.dividendYield = Number(url.searchParams.get('dividendYield') || 0);
          input.optionType = url.searchParams.get('optionType') || 'call';
          if (!Number.isFinite(input.riskFreeRate) || !Number.isFinite(input.dividendYield)) {
            return send(res, 400, { status: 'error', code: 'INVALID_GREEKS_INPUT', message: 'Rate harus berupa angka finite.' }, 'application/json', { 'cache-control': 'no-store' });
          }
          try {
            const result = calculateOptionGreeks(input);
            return send(res, 200, { status: 'success', calculated_at: new Date().toISOString(), ...result }, 'application/json', { 'cache-control': 'no-store' });
          } catch (error) {
            return send(res, 400, { status: 'error', code: 'INVALID_GREEKS_INPUT', message: String(error.message || 'Input Greeks tidak valid.') }, 'application/json', { 'cache-control': 'no-store' });
          }
        }
        if (url.pathname === '/api/quant/models/calculate' && req.method === 'POST') {
          let size = 0;
          const chunks = [];
          req.on('data', (chunk) => {
            size += chunk.length;
            if (size <= 20000) chunks.push(chunk);
          });
          req.on('end', () => {
            if (size > 20000) return send(res, 413, { status: 'error', code: 'QUANT_INPUT_TOO_LARGE', message: 'Input model maksimal 20 KB.' }, 'application/json', { 'cache-control': 'no-store' });
            let input;
            try { input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
            catch { return send(res, 400, { status: 'error', code: 'QUANT_JSON_INVALID', message: 'Format JSON tidak valid.' }, 'application/json', { 'cache-control': 'no-store' }); }
            try {
              const result = calculateQuantModel(input);
              return send(res, 200, result, 'application/json', { 'cache-control': 'no-store' });
            } catch (error) {
              const message = String(error.message || 'Quant model input invalid').slice(0, 240);
              return send(res, 400, { status: 'error', code: 'QUANT_MODEL_INPUT_INVALID', message }, 'application/json', { 'cache-control': 'no-store' });
            }
          });
          return;
        }
        if (url.pathname === '/api/quant/status' && req.method === 'GET') {
          const quantFiles = {
            research_source_available: fs.existsSync(path.join(__dirname, 'research/python/run_quant_pipeline.py')),
            pair_research_source_available: fs.existsSync(path.join(__dirname, 'research/python/pair_trading.py')),
            factor_research_source_available: fs.existsSync(path.join(__dirname, 'research/python/pca_factors.py')),
            advanced_models_source_available: fs.existsSync(path.join(__dirname, 'research/python/quant_advanced.py')),
            backtest_source_available: fs.existsSync(path.join(__dirname, 'research/python/backtest_engine.py')),
            greeks_source_available: fs.existsSync(path.join(__dirname, 'lib/options-greeks.js')),
            formula_calculator_available: fs.existsSync(path.join(__dirname, 'lib/quant-models.js')),
            paper_engine_source_available: fs.existsSync(path.join(__dirname, 'src/quant/paper.mts')),
            validation_source_available: fs.existsSync(path.join(__dirname, 'research/python/validation.py'))
          };
          return send(res, 200, {
            status: 'success',
            checked_at: new Date().toISOString(),
            ...quantFiles,
            formula_calculator_ready: true,
            research_runtime_ready: false,
            worker_running: false,
            scheduler_running: false,
            event_stream_enabled: false,
            live_execution_enabled: false,
            order_submission_enabled: false,
            withdrawal_enabled: false
          }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/quant/binance' && req.method === 'GET') {
          let upstream;
          try {
            upstream = buildPublicFuturesRequest(url.searchParams);
          } catch (error) {
            const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? String(error.code) : 'INVALID_QUANT_BINANCE_REQUEST';
            return send(res, 400, { status: 'error', code, message: 'Permintaan data publik Binance tidak valid.' }, 'application/json', { 'cache-control': 'no-store' });
          }
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6000);
          fetch(upstream.url, { signal: controller.signal, headers: { accept: 'application/json' } })
            .then(async (response) => {
              clearTimeout(timer);
              if (!response.ok) throw new Error('UPSTREAM_HTTP_' + response.status);
              const payload = await response.json();
              send(res, 200, payload, 'application/json', { 'cache-control': `public, max-age=${upstream.cacheSeconds}` });
            })
            .catch(() => {
              clearTimeout(timer);
              send(res, 502, { status: 'error', code: 'QUANT_BINANCE_UNAVAILABLE', message: 'Data publik Binance belum tersedia. Visualisasi tetap aman dan tidak membuka posisi.' }, 'application/json', { 'cache-control': 'no-store' });
            });
          return;
        }
        if (url.pathname === '/api/health') {
          const storage = { status: storageErrorCode ? 'error' : storageChecked ? 'ok' : 'unchecked', code: storageErrorCode };
          return send(res, 200, { status: 'ok', storage }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ready') {
          const storage = { status: storageErrorCode ? 'error' : storageChecked ? 'ok' : 'unchecked', code: storageErrorCode };
          return send(res, storageErrorCode ? 503 : 200, { status: storageErrorCode ? 'degraded' : storageChecked ? 'ready' : 'starting', storage }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/snapshot' && req.method === 'GET') {
          const age = st.lastOk ? Date.now() - Date.parse(st.lastOk) : null;
          // ETag murah dari metadata state: berubah saat refresh atau saat daftar alert/news berubah.
          // Menghindari serialisasi dan pengiriman payload besar pada request bersyarat (304).
          const etag = '"' + [st.lastOk || '-', st.lastRefresh || '-', st.tokens.length, st.alerts.length, st.news.length, (st.earlyGems || []).length].join('-') + '"';
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { 'cache-control': 'public, max-age=30', etag, 'x-content-type-options': 'nosniff' });
            return res.end();
          }
          return send(res, 200, { status: 'success', server_time: new Date().toISOString(), last_refresh: st.lastRefresh, last_ok: st.lastOk,
            stale: age === null || age > cfg.refreshMs * 3, health: st.health, filters: { min_mcap: cfg.minMcap, max_mcap: cfg.maxMcap, min_volume: cfg.minVolume },
            tokens: st.tokens.map((t) => ({ ...t, fundamental: st.fundamentals[t.id] || null, vol10m: (st.vol10m || {})[t.id] || null })), exchange: st.exchStats || null, news: st.news, unlocks: st.unlocks, alerts: st.alerts.slice(0, 50), early_gems: Array.isArray(st.earlyGems) ? st.earlyGems : [], early_gems_meta: st.earlyGemsMeta || null,
            config_needed: { telegram: !(cfg.tgToken && cfg.tgChat), coingecko_key: !cfg.cgKey, onchain_key: !cfg.cgKey, early_gems_enabled: cfg.earlyGemsEnabled !== false, onchain_refresh_min: cfg.onchainRefreshMin || 60, goplus_enabled: Boolean(process.env.GOPLUS_ACCESS_TOKEN || (process.env.GOPLUS_APP_KEY && process.env.GOPLUS_APP_SECRET)), goplus_usage: { day_count: Number(st.goplusUsage?.day_count || 0), month_count: Number(st.goplusUsage?.month_count || 0), daily_limit: 1000, monthly_limit: 5000 }, unlock_source: !cfg.unlocksUrl && !st.unlocks.length } },
          'application/json', { 'cache-control': 'public, max-age=30', etag });
        }
        if (url.pathname === '/api/ai/queue' && req.method === 'GET') {
          return send(res, 200, { status: 'success', queue: getAIRequestQueueSnapshot() }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ai/usage' && req.method === 'GET') {
          return send(res, 200, { status: 'success', usage: getProviderUsageSnapshot(st.aiUsage) }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ai/group' && req.method === 'GET') {
          return send(res, 200, { status: 'success', group: st.aiGroup || null }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ai/workspace' && req.method === 'GET') {
          return send(res, 200, { status: 'success', workspace: st.aiWorkspace || null }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ai/command' && req.method === 'POST') {
          if (!hasValidAdminToken(req.headers['x-admin-token'])) return send(res, 403, { status: 'error', message: 'ADMIN_TOKEN tidak cocok' });
          let size = 0; const chunks = [];
          req.on('data', (chunk) => { size += chunk.length; if (size <= 10000) chunks.push(chunk); });
          req.on('end', () => {
            if (size > 10000) return send(res, 413, { status: 'error', message: 'Perintah terlalu panjang' });
            let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return send(res, 400, { status: 'error', message: 'Format perintah tidak valid' }); }
            const instruction = typeof body.instruction === 'string' ? body.instruction.trim().slice(0, 2000) : '';
            if (!instruction) return send(res, 400, { status: 'error', message: 'Tulis perintah terlebih dahulu' });
            const allowed = ['gemini', 'groq', 'openrouter', 'openai'];
            const participants = Array.isArray(body.participants) ? [...new Set(body.participants.filter((p) => allowed.includes(p)))] : allowed;
            if (!participants.length) return send(res, 400, { status: 'error', message: 'Pilih minimal satu peserta rapat' });
            if (workspaceBusy) return send(res, 409, { status: 'running', message: 'Rapat sebelumnya masih berlangsung' });
            const commandId = 'meeting-' + Date.now();
            workspaceBusy = runWorkspaceReview({ ...workspaceContext(), instruction, participants }, { onUsage: recordAIUsage })
              .then((result) => { result.command_id = commandId; result.instruction = instruction; st.aiWorkspace = { ...(st.aiWorkspace || {}), last: result }; persistState(); return result; })
              .catch((e) => { console.error('AI command error', String(e.message || e).slice(0, 160)); return null; })
              .finally(() => { workspaceBusy = null; });
            return send(res, 202, { status: 'started', command_id: commandId }, 'application/json', { 'cache-control': 'no-store' });
          });
          return;
        }
        if (url.pathname === '/api/ai/workspace/run' && req.method === 'POST') {
          if (!hasValidAdminToken(req.headers['x-admin-token'])) return send(res, 403, { status: 'error', message: 'Dilarang' });
          if (workspaceBusy) return send(res, 202, { status: 'running' });
          runWorkspace();
          return send(res, 202, { status: 'started' }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ai/group/run' && req.method === 'POST') {
          if (!hasValidAdminToken(req.headers['x-admin-token'])) return send(res, 403, { status: 'error', message: 'Dilarang' });
          if (aiBusy) return send(res, 202, { status: 'running' });
          aiBusy = runGroup({ tokens: st.tokens, stale: !st.lastOk || Date.now() - Date.parse(st.lastOk) > cfg.refreshMs * 3 }, { onUsage: recordAIUsage })
            .then((result) => { st.aiGroup = { ...(st.aiGroup || {}), last: result }; persistState(); return result; })
            .catch((e) => { console.error('AI group error', e.message); return null; })
            .finally(() => { aiBusy = null; });
          return send(res, 202, { status: 'started' }, 'application/json', { 'cache-control': 'no-store' });
        }
        if (url.pathname === '/api/ai/gemini-test' && req.method === 'POST') {
          if (!hasValidAdminToken(req.headers['x-admin-token'])) return send(res, 403, { status: 'error', message: 'Dilarang' });
          let size = 0;
          const chunks = [];
          req.on('data', (chunk) => { size += chunk.length; if (size <= 50000) chunks.push(chunk); });
          req.on('end', async () => {
            if (size > 50000) return send(res, 413, { status: 'error', message: 'Data terlalu besar' }, 'application/json', { 'cache-control': 'no-store' });
            let marketData;
            try { marketData = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
            catch { return send(res, 400, { status: 'error', message: 'Format JSON tidak valid' }, 'application/json', { 'cache-control': 'no-store' }); }
            try {
              const analysis = await analyzeMarket(marketData, { onUsage: recordAIUsage });
              return send(res, 200, { status: 'success', analysis }, 'application/json', { 'cache-control': 'no-store' });
            } catch (e) {
              return send(res, 502, { status: 'error', message: String(e.message || e).slice(0, 200) }, 'application/json', { 'cache-control': 'no-store' });
            }
          });
          return;
        }
        if (url.pathname === '/api/refresh' && req.method === 'POST') {
          if (!hasValidAdminToken(req.headers['x-admin-token'])) return send(res, 403, { status: 'error', message: 'Dilarang' });
          doRefresh(); return send(res, 202, { status: 'started' });
        }
        return send(res, 404, { status: 'error', message: 'Tidak ditemukan' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { status: 'error' });
      let rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const file = path.normalize(path.join(PUB, rel));
      if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Tidak ditemukan', 'text/plain');
      send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream', file.endsWith('sw.js') ? { 'cache-control': 'no-cache' } : {});
    } catch { send(res, 500, { status: 'error', message: 'Kesalahan server' }); }
  });
  let timer;
  const runDailyReport = async () => {
    const now = new Date();
    const jakarta = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const day = [jakarta.getFullYear(), String(jakarta.getMonth() + 1).padStart(2, '0'), String(jakarta.getDate()).padStart(2, '0')].join('-');
    if (jakarta.getHours() < reportHour || st.aiGroup?.dailyReportDate === day || aiBusy || !st.lastOk) return;
    aiBusy = runGroup({ tokens: st.tokens, stale: !st.lastOk || Date.now() - Date.parse(st.lastOk) > cfg.refreshMs * 3 }, { onUsage: recordAIUsage })
      .then((result) => {
        st.aiGroup = { ...(st.aiGroup || {}), last: result, dailyReportDate: day };
        persistState();
      })
      .catch((e) => console.error('AI daily report error', e.message))
      .finally(() => { aiBusy = null; });
    await aiBusy;
  };
  const runDailyWorkspace = async () => {
    if (process.env.AI_WORKSPACE_ENABLED === '0') return;
    const now = new Date();
    const jakarta = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const day = [jakarta.getFullYear(), String(jakarta.getMonth() + 1).padStart(2, '0'), String(jakarta.getDate()).padStart(2, '0')].join('-');
    if (jakarta.getHours() < workspaceHour || st.aiWorkspace?.dailyReviewDate === day || workspaceBusy) return;
    workspaceBusy = runWorkspaceReview(workspaceContext(), { onUsage: recordAIUsage })
      .then((result) => { st.aiWorkspace = { ...(st.aiWorkspace || {}), last: result, dailyReviewDate: day }; persistState(); })
      .catch((e) => console.error('AI daily workspace error', String(e.message || e).slice(0, 160)))
      .finally(() => { workspaceBusy = null; });
    await workspaceBusy;
  };
  const start = () => {
    ready.then(() => {
      doRefresh();
      timer = setInterval(doRefresh, cfg.refreshMs);
    aiTimer = setInterval(runDailyReport, 60000);
    workspaceTimer = setInterval(runDailyWorkspace, 60000);
      runDailyReport();
      runDailyWorkspace();
    }).catch(() => {});
    return server;
  };
  const stop = () => { clearInterval(timer); clearInterval(aiTimer); clearInterval(workspaceTimer); server.close(); };
  return { server, start, stop, state: st, refresh: doRefresh, ready };
}

if (require.main === module) {
  const cfg = ingest.loadConfig();
  const app = createApp({ cfg });
  app.ready.then(() => app.start().listen(cfg.port, () => console.log(`RADAR AI V2 di port ${cfg.port}`))).catch((error) => { console.error('RADAR storage unavailable:', String(error.code || error.message || error)); process.exitCode = 1; });
  process.on('SIGTERM', () => { app.stop(); process.exit(0); });
}
module.exports = { createApp, resolveClientIp, createRateLimiter };
