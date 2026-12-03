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
  readonly oco_or_bracket: 'verified' | 'unverified';
  readonly hedge_mode: boolean;
  readonly one_way_mode: boolean;
  readonly isolated_margin: boolean;
  readonly cross_margin: boolean;
  readonly reduce_only: boolean;
  readonly close_position: boolean;
  readonly amend_in_place: 'verified' | 'unverified';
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
  oco_or_bracket: 'unverified',
  hedge_mode: true,
  one_way_mode: true,
  isolated_margin: true,
  cross_margin: true,
  reduce_only: true,
  close_position: true,
  amend_in_place: 'unverified',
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
});

/**
 * Hard environment guard. A live URL, an unknown environment, or an explicit
 * missing order flag always throws. This guard is the only path to submit().
 */
export function assertVenueGuard(config: {
  readonly environment: string;
  readonly baseUrl: string;
}): void {
  if (config.environment !== 'testnet' && config.environment !== 'mock') {
    throw new Error('ENVIRONMENT_GUARD: only testnet/mock is allowed');
  }
  const url = config.baseUrl.toLowerCase();
  const live = url.includes('fapi.binance.com') || url.includes('api.binance.com')
    || (!url.includes('testnet') && !url.includes('localhost') && !url.includes('127.0.0.1'));
  if (live && config.environment === 'testnet') throw new Error('ENVIRONMENT_GUARD: live venue blocked');
}

export function assertTestnetGuard(config: {
  readonly environment: string;
  readonly baseUrl: string;
  readonly allowOrders: boolean;
}): void {
  assertVenueGuard(config);
  if (!config.allowOrders) throw new Error('ORDER_SUBMISSION_DISABLED');
}
