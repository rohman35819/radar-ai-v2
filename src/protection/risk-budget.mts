/**
 * Deterministic entry-risk budget. This is a proposal gate only: it does not
 * submit orders, change runtime controls, or enable paper/live execution.
 * Missing, stale or invalid inputs always reject.
 */
export type RiskSide = 'LONG' | 'SHORT';

export interface EntryRiskInput {
  readonly side: RiskSide;
  readonly equity: number;
  readonly risk_fraction: number;
  readonly max_daily_loss: number;
  readonly realized_daily_loss: number;
  readonly open_risk: number;
  readonly max_exposure_fraction: number;
  readonly open_exposure: number;
  readonly entry_price: number;
  readonly stop_loss: number;
  readonly take_profit_1: number;
  readonly take_profit_2: number;
  readonly take_profit_3: number;
  readonly fee_bps_per_side: number;
  readonly expected_slippage_bps_per_side: number;
  readonly max_slippage_bps_per_side: number;
  readonly spread_bps: number;
  readonly max_spread_bps: number;
  readonly quote_volume_24h: number;
  readonly max_volume_participation: number;
  readonly quantity_step: number;
  readonly price_tick: number;
  readonly min_quantity: number;
  readonly min_notional: number;
  readonly observed_at: string;
  readonly now_ms: number;
  readonly max_data_age_ms: number;
}

export interface EntryRiskResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly quantity: number | null;
  readonly notional: number | null;
  readonly risk_budget: number | null;
  readonly estimated_stop_loss: number | null;
  readonly estimated_round_trip_cost: number | null;
  readonly exposure_after: number | null;
}

const EPS = 1e-9;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
const floorStep = (value: number, step: number): number => {
  const units = value / step;
  return Number((Math.floor(units + EPS) * step).toFixed(10));
};

/** Validate complete SL/TP1/TP2/TP3 and size within risk, exposure and liquidity caps. */
export function evaluateEntryRisk(input: EntryRiskInput): EntryRiskResult {
  const reasons: string[] = [];
  const requiredNumbers: (keyof EntryRiskInput)[] = [
    'equity','risk_fraction','max_daily_loss','realized_daily_loss','open_risk',
    'max_exposure_fraction','open_exposure','entry_price','stop_loss',
    'take_profit_1','take_profit_2','take_profit_3','fee_bps_per_side',
    'expected_slippage_bps_per_side','max_slippage_bps_per_side','spread_bps',
    'max_spread_bps','quote_volume_24h','max_volume_participation','quantity_step',
    'min_quantity','min_notional','price_tick','now_ms','max_data_age_ms',
  ];
  for (const key of requiredNumbers) if (!finite(input[key])) reasons.push(`RISK_INPUT_INVALID_${String(key).toUpperCase()}`);
  if (input.side !== 'LONG' && input.side !== 'SHORT') reasons.push('RISK_SIDE_INVALID');
  if (typeof input.observed_at !== 'string' || !Number.isFinite(Date.parse(input.observed_at))) reasons.push('RISK_MARKET_TIMESTAMP_INVALID');
  if (reasons.length) return reject(reasons);

  if (!positive(input.equity)) reasons.push('RISK_EQUITY_INVALID');
  if (!(input.risk_fraction > 0 && input.risk_fraction <= 0.05)) reasons.push('RISK_FRACTION_OUT_OF_RANGE');
  if (!positive(input.max_daily_loss)) reasons.push('DAILY_LOSS_LIMIT_INVALID');
  if (input.realized_daily_loss < 0 || input.open_risk < 0 || input.open_exposure < 0) reasons.push('RISK_ACCUMULATOR_INVALID');
  if (!(input.max_exposure_fraction > 0 && input.max_exposure_fraction <= 1)) reasons.push('MAX_EXPOSURE_FRACTION_INVALID');
  if (!positive(input.entry_price) || !positive(input.stop_loss)
    || !positive(input.take_profit_1) || !positive(input.take_profit_2) || !positive(input.take_profit_3)) {
    reasons.push('ENTRY_OR_PROTECTION_PRICE_INVALID');
  }
  if (input.side === 'LONG') {
    if (!(input.stop_loss < input.entry_price && input.take_profit_1 > input.entry_price
      && input.take_profit_1 < input.take_profit_2 && input.take_profit_2 < input.take_profit_3)) {
      reasons.push('LONG_SL_TP_ORDER_INVALID');
    }
  } else if (!(input.stop_loss > input.entry_price && input.take_profit_1 < input.entry_price
    && input.take_profit_1 > input.take_profit_2 && input.take_profit_2 > input.take_profit_3)) {
    reasons.push('SHORT_SL_TP_ORDER_INVALID');
  }
  if (input.fee_bps_per_side < 0 || input.expected_slippage_bps_per_side < 0
    || input.max_slippage_bps_per_side <= 0 || input.spread_bps < 0 || input.max_spread_bps <= 0) {
    reasons.push('COST_OR_MARKET_LIMIT_INVALID');
  }
  if (input.expected_slippage_bps_per_side > input.max_slippage_bps_per_side) reasons.push('SLIPPAGE_LIMIT_EXCEEDED');
  if (input.spread_bps > input.max_spread_bps) reasons.push('SPREAD_LIMIT_EXCEEDED');
  if (!positive(input.quote_volume_24h) || !(input.max_volume_participation > 0 && input.max_volume_participation <= 0.05)) {
    reasons.push('LIQUIDITY_INPUT_INVALID');
  }
  if (!positive(input.quantity_step) || !positive(input.price_tick) || !positive(input.min_quantity) || !positive(input.min_notional)) {
    reasons.push('EXCHANGE_FILTERS_INVALID');
  }
  if (positive(input.price_tick)) {
    for (const [name, price] of [['ENTRY', input.entry_price], ['STOP', input.stop_loss], ['TP1', input.take_profit_1], ['TP2', input.take_profit_2], ['TP3', input.take_profit_3]] as const) {
      if (positive(price) && Math.abs(price / input.price_tick - Math.round(price / input.price_tick)) > 1e-7) reasons.push(`PRICE_TICK_ALIGNMENT_${name}`);
    }
  }
  const age = input.now_ms - Date.parse(input.observed_at);
  if (!Number.isFinite(age) || age < -1000 || age > input.max_data_age_ms || input.max_data_age_ms <= 0) {
    reasons.push('MARKET_DATA_STALE_OR_INVALID');
  }
  const dailyRemaining = input.max_daily_loss - input.realized_daily_loss - input.open_risk;
  if (dailyRemaining <= EPS) reasons.push('DAILY_LOSS_LIMIT_REACHED');
  const exposureCap = input.equity * input.max_exposure_fraction;
  const exposureRemaining = exposureCap - input.open_exposure;
  if (exposureRemaining <= EPS) reasons.push('MAX_EXPOSURE_REACHED');
  if (reasons.length) return reject(reasons);

  const riskBudget = Math.min(input.equity * input.risk_fraction, dailyRemaining);
  const stopDistance = Math.abs(input.entry_price - input.stop_loss);
  // Charge both entry and exit sides for fees and expected slippage.
  const roundTripBps = 2 * (input.fee_bps_per_side + input.expected_slippage_bps_per_side);
  const costPerUnit = input.entry_price * roundTripBps / 10000;
  const riskPerUnit = stopDistance + costPerUnit;
  if (!positive(riskPerUnit)) return reject(['RISK_PER_UNIT_INVALID']);
  const riskLimitedQty = riskBudget / riskPerUnit;
  const exposureLimitedQty = exposureRemaining / input.entry_price;
  const liquidityLimitedQty = input.quote_volume_24h * input.max_volume_participation / input.entry_price;
  const quantity = floorStep(Math.min(riskLimitedQty, exposureLimitedQty, liquidityLimitedQty), input.quantity_step);
  const notional = quantity * input.entry_price;
  if (!positive(quantity) || quantity < input.min_quantity) reasons.push('POSITION_BELOW_MIN_QUANTITY');
  if (notional < input.min_notional) reasons.push('POSITION_BELOW_MIN_NOTIONAL');
  const estimatedStopLoss = quantity * riskPerUnit;
  if (estimatedStopLoss > riskBudget + EPS) reasons.push('RISK_BUDGET_EXCEEDED');
  if (input.open_exposure + notional > exposureCap + EPS) reasons.push('MAX_EXPOSURE_EXCEEDED');
  if (reasons.length) return reject(reasons);

  return {
    ok: true, reasons: [], quantity, notional, risk_budget: riskBudget,
    estimated_stop_loss: estimatedStopLoss,
    estimated_round_trip_cost: quantity * costPerUnit,
    exposure_after: input.open_exposure + notional,
  };
}

function reject(reasons: readonly string[]): EntryRiskResult {
  return { ok: false, reasons: [...new Set(reasons)], quantity: null, notional: null,
    risk_budget: null, estimated_stop_loss: null, estimated_round_trip_cost: null, exposure_after: null };
}
