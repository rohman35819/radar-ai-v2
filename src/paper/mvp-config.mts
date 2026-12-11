/**
 * Explicit configuration for the RADAR AI V2 paper-trading MVP.
 *
 * This is a VIRTUAL account only. It never reads a Binance balance, never
 * sends an order (not even testnet), and never changes production controls.
 * Every safety field is validated before a simulation can start, and the
 * validator is intentionally fail-closed.
 */

export interface PaperMvpConfig {
  /** Virtual starting capital, in USD. Not tied to any real account. */
  readonly starting_equity_usd: number;
  /** Paper ledger identity for provenance; never a real account id. */
  readonly account_id: string;
  readonly paper_only: true;
  readonly live_trading: false;
  readonly execute_trade: false;
  readonly withdraw: false;
  /** Autonomy must never exceed stage 1 for paper trading. */
  readonly autonomy_stage: 1;
  /** Must remain zero. Paper simulation must not spend a real budget. */
  readonly daily_budget_usd: 0;
  /** Production kill switch is not touched by this module. */
  readonly kill_switch_managed_by_owner: true;
  readonly fee_bps_per_side: number;
  readonly slippage_bps_per_side: number;
  /** Gross notional cap as a fraction of virtual starting equity (<= 0.1). */
  readonly max_exposure: number;
  readonly leverage: number;
  readonly signal_threshold: number;
  readonly stop_loss_pct: number;
  /** Staged take-profit ladder: fraction of the original position closed at each level. */
  readonly take_profit: readonly [
    { readonly id: 'TP1'; readonly pct: number; readonly close_fraction: number },
    { readonly id: 'TP2'; readonly pct: number; readonly close_fraction: number },
    { readonly id: 'TP3'; readonly pct: number; readonly close_fraction: number },
  ];
  readonly max_risk_per_trade_pct: number;
  readonly public_data_base: string;
}

export const PAPER_MVP_CONFIG: PaperMvpConfig = {
  starting_equity_usd: 10_000,
  account_id: 'radar-paper-virtual-001',
  paper_only: true,
  live_trading: false,
  execute_trade: false,
  withdraw: false,
  autonomy_stage: 1,
  daily_budget_usd: 0,
  kill_switch_managed_by_owner: true,
  fee_bps_per_side: 4,
  slippage_bps_per_side: 1,
  max_exposure: 0.1,
  leverage: 3,
  signal_threshold: 0.65,
  stop_loss_pct: 0.02,
  take_profit: [
    { id: 'TP1', pct: 0.02, close_fraction: 0.3 },
    { id: 'TP2', pct: 0.04, close_fraction: 0.3 },
    { id: 'TP3', pct: 0.06, close_fraction: 0.4 },
  ],
  max_risk_per_trade_pct: 1,
  public_data_base: 'https://data-api.binance.vision/api/v3',
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Fail-closed check. Returns a list of violations; empty means safe to run. */
export function validatePaperMvpConfig(value: unknown): readonly string[] {
  const c = value as PaperMvpConfig | null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['CONFIG_NOT_OBJECT'];
  const errors: string[] = [];
  if (!isFiniteNumber(c.starting_equity_usd) || c.starting_equity_usd <= 0 || c.starting_equity_usd > 1_000_000) {
    errors.push('VIRTUAL_BALANCE_INVALID');
  }
  if (typeof c.account_id !== 'string' || !/^[a-z0-9-]{3,64}$/.test(c.account_id)) errors.push('ACCOUNT_ID_INVALID');
  if (c.paper_only !== true) errors.push('PAPER_ONLY_MUST_BE_TRUE');
  if (c.live_trading !== false) errors.push('LIVE_TRADING_MUST_BE_FALSE');
  if (c.execute_trade !== false) errors.push('EXECUTE_TRADE_MUST_BE_FALSE');
  if (c.withdraw !== false) errors.push('WITHDRAW_MUST_BE_FALSE');
  if (c.autonomy_stage !== 1) errors.push('AUTONOMY_STAGE_MUST_BE_1');
  if (c.daily_budget_usd !== 0) errors.push('DAILY_BUDGET_MUST_BE_ZERO');
  if (c.kill_switch_managed_by_owner !== true) errors.push('KILL_SWITCH_MUST_REMAIN_OWNER_CONTROLLED');
  if (!isFiniteNumber(c.fee_bps_per_side) || c.fee_bps_per_side < 0 || c.fee_bps_per_side > 10) errors.push('FEE_BPS_INVALID');
  if (!isFiniteNumber(c.slippage_bps_per_side) || c.slippage_bps_per_side < 0 || c.slippage_bps_per_side > 10) errors.push('SLIPPAGE_BPS_INVALID');
  if (!isFiniteNumber(c.max_exposure) || c.max_exposure <= 0 || c.max_exposure > 0.1) errors.push('MAX_EXPOSURE_INVALID');
  if (!isFiniteNumber(c.leverage) || c.leverage <= 0 || c.leverage > 10) errors.push('LEVERAGE_INVALID');
  if (!isFiniteNumber(c.signal_threshold) || c.signal_threshold <= 0 || c.signal_threshold > 1) errors.push('SIGNAL_THRESHOLD_INVALID');
  if (!isFiniteNumber(c.stop_loss_pct) || c.stop_loss_pct <= 0 || c.stop_loss_pct >= 0.1) errors.push('STOP_LOSS_INVALID');
  if (!isFiniteNumber(c.max_risk_per_trade_pct) || c.max_risk_per_trade_pct <= 0 || c.max_risk_per_trade_pct > 2) {
    errors.push('MAX_RISK_INVALID');
  }
  if (!Array.isArray(c.take_profit) || c.take_profit.length !== 3) {
    errors.push('TAKE_PROFIT_LADDER_INVALID');
  } else {
    const ids = c.take_profit.map((level) => level?.id);
    if (ids.join(',') !== 'TP1,TP2,TP3') errors.push('TAKE_PROFIT_IDS_INVALID');
    const fractions = c.take_profit.map((level) => level?.close_fraction);
    const pcts = c.take_profit.map((level) => level?.pct);
    if (![...fractions, ...pcts].every(isFiniteNumber)) errors.push('TAKE_PROFIT_VALUES_INVALID');
    else {
      const [f1, f2, f3] = [fractions[0]!, fractions[1]!, fractions[2]!];
      const [p1, p2, p3] = [pcts[0]!, pcts[1]!, pcts[2]!];
      if (!(p1 < p2 && p2 < p3)) errors.push('TAKE_PROFIT_ORDER_INVALID');
      if (Math.abs(f1 + f2 + f3 - 1) > 1e-9) errors.push('TAKE_PROFIT_FRACTIONS_INVALID');
      if (p1 <= 0 || p3 >= 1) errors.push('TAKE_PROFIT_RANGE_INVALID');
    }
  }
  if (typeof c.public_data_base !== 'string' || !/^https:\/\/[a-z0-9.-]+/i.test(c.public_data_base)) {
    errors.push('PUBLIC_DATA_BASE_INVALID');
  }
  return errors;
}

/** Assert safety and return the config, or throw with the exact violations. */
export function requirePaperMvpConfig(value: unknown): PaperMvpConfig {
  const errors = validatePaperMvpConfig(value);
  if (errors.length > 0) throw new Error(`PAPER_MVP_UNSAFE_CONFIG:${errors.join(',')}`);
  return value as PaperMvpConfig;
}
