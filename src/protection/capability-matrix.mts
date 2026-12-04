/**
 * Venue capability matrix for the protection engine (Divisi 03 contract).
 *
 * Only Binance USD-M Futures TESTNET is an initial target. Spot semantics are
 * NOT assumed to match futures semantics and are not part of this capability.
 */
export interface VenueCapabilityMatrix {
  readonly venue: string;
  readonly environment: 'testnet' | 'mock';
  readonly products: readonly string[];
  readonly native_stop_market: boolean;
  readonly native_take_profit_market: boolean;
  readonly native_trailing_stop: boolean;
  readonly oco_or_bracket: 'verified' | 'unverified' | 'not_supported';
  readonly hedge_mode: boolean;
  readonly one_way_mode: boolean;
  readonly isolated_margin: boolean;
  readonly cross_margin: boolean;
  readonly reduce_only: boolean;
  readonly close_position: boolean;
  readonly amend_in_place: 'verified' | 'unverified' | 'limit_only';
  readonly conditional_order_endpoint: string;
  readonly mark_price_trigger: boolean;
  readonly trigger_semantics: string;
  readonly reduce_semantics: string;
  readonly rate_limit_note: string;
  readonly paper_only: true;
}

export const BINANCE_FUTURES_TESTNET: VenueCapabilityMatrix = Object.freeze({
  venue: 'binance-usd-m-futures',
  environment: 'testnet',
  products: ['usd-m-futures'],
  native_stop_market: true,
  native_take_profit_market: true,
  native_trailing_stop: true,
  oco_or_bracket: 'not_supported',
  conditional_order_endpoint: 'POST/DELETE/GET /fapi/v1/algoOrder with algoType=CONDITIONAL (effective 2025-12-09; -4120 on /fapi/v1/order)',
  hedge_mode: true,
  one_way_mode: true,
  isolated_margin: true,
  cross_margin: true,
  reduce_only: true,
  close_position: true,
  amend_in_place: 'limit_only',
  mark_price_trigger: true,
  trigger_semantics: 'STOP_MARKET/TAKE_PROFIT_MARKET trigger on MARK_PRICE by default; stop-market may slip and trigger is not a fill price.',
  reduce_semantics: 'Reduce-only SELL closes LONG, BUY closes SHORT. Hedge mode requires matching positionSide; one-way mode must omit it.',
  rate_limit_note: 'Signed REST order endpoints are rate limited; adapter uses idempotent clientOrderId and bounded retries only.',
  paper_only: true,
});

export const MOCK_FUTURES: VenueCapabilityMatrix = Object.freeze({
  ...BINANCE_FUTURES_TESTNET,
  venue: 'mock-futures',
  environment: 'mock',
  oco_or_bracket: 'verified',
  amend_in_place: 'verified',
  conditional_order_endpoint: 'in-memory conditional orders (no venue call)',
});

/**
 * Hard environment guard. A live URL, an unknown environment, or an explicit
 * missing order flag always throws. This guard is the only path to submit().
 */
/** Strict host allowlist. A "testnet" substring anywhere in a URL is NOT proof. */
export function assertVenueGuard(config: {
  readonly environment: string;
  readonly baseUrl: string;
}): void {
  if (config.environment !== 'testnet' && config.environment !== 'mock') {
    throw new Error('ENVIRONMENT_GUARD: only testnet/mock is allowed');
  }
  let parsed: URL;
  try { parsed = new URL(config.baseUrl); }
  catch { throw new Error('ENVIRONMENT_GUARD: invalid base URL'); }
  const host = parsed.hostname.toLowerCase();
  const testnetHosts = new Set(['testnet.binancefuture.com', 'demo-fapi.binance.com']);
  if (config.environment === 'testnet') {
    if (host.includes('binance.com') && !testnetHosts.has(host)) {
      throw new Error('ENVIRONMENT_GUARD: live venue blocked');
    }
    if (!testnetHosts.has(host) || parsed.protocol !== 'https:') {
      throw new Error('ENVIRONMENT_GUARD: testnet host or protocol not allowed');
    }
  } else if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error('ENVIRONMENT_GUARD: mock host not allowed');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash
    || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    throw new Error('ENVIRONMENT_GUARD: base URL must not carry credentials, path, query or fragment');
  }
}

export function assertTestnetGuard(config: {
  readonly environment: string;
  readonly baseUrl: string;
  readonly allowOrders: boolean;
}): void {
  assertVenueGuard(config);
  if (!config.allowOrders) throw new Error('ORDER_SUBMISSION_DISABLED');
}
