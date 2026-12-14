/**
 * Environment-configured public Binance USD-M Futures source for the Quant Agent.
 *
 * No host, token or secret is embedded in source. The base URL is supplied by
 * the deployment environment (e.g. the project's allowlisted read-only proxy).
 * Missing/invalid configuration fails closed: the agent never falls back to a
 * hardcoded exchange host. Public data only; no API key or signed request.
 */

export interface FuturesSource {
  readonly baseUrl: string;
  readonly proxyMode: boolean;
}

const ENDPOINTS = new Set([
  "/fapi/v1/klines",
  "/fapi/v1/premiumIndex",
  "/fapi/v1/exchangeInfo",
  "/fapi/v1/ticker/bookTicker",
  "/fapi/v1/ticker/24hr",
  "/fapi/v1/ticker/price",
  "/fapi/v1/depth",
]);
const PARAMS = new Set(["symbol", "interval", "limit"]);

export function resolveFuturesSource(env: Readonly<Record<string, string | undefined>>): FuturesSource {
  const raw = String(env.RADAR_BINANCE_FUTURES_BASE ?? "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("FUTURES_BASE_NOT_CONFIGURED");
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/.test(raw);
  if (!raw.startsWith("https://") && !local) throw new Error("FUTURES_BASE_SCHEME_INVALID");
  const mode = String(env.RADAR_BINANCE_FUTURES_MODE ?? "").trim().toLowerCase();
  if (mode && mode !== "proxy" && mode !== "direct") throw new Error("FUTURES_MODE_INVALID");
  return { baseUrl: raw, proxyMode: mode !== "direct" };
}

export function futuresUrl(source: FuturesSource, endpoint: string, params: Record<string, string> = {}): string {
  if (!ENDPOINTS.has(endpoint)) throw new Error("FUTURES_ENDPOINT_NOT_ALLOWED");
  const query = new URLSearchParams();
  if (source.proxyMode) query.set("path", endpoint);
  for (const [key, value] of Object.entries(params)) {
    if (!PARAMS.has(key)) throw new Error("FUTURES_PARAM_NOT_ALLOWED");
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(value)) throw new Error("FUTURES_PARAM_INVALID");
    query.set(key, value);
  }
  if (!query.has("symbol")) query.set("symbol", "BTCUSDT");
  return source.proxyMode
    ? `${source.baseUrl}?${query.toString()}`
    : `${source.baseUrl}${endpoint}?${query.toString()}`;
}
