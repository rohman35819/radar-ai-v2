/**
 * Internal paper-only leverage accounting. No exchange client, no order path.
 *
 * Margin rules come from a checksummed public Binance USD-M exchangeInfo snapshot;
 * this module never invents a leverage bracket. Leverage only reduces required
 * margin — it never raises the approved virtual notional/risk cap.
 */
export type Side = 'LONG' | 'SHORT';

export interface SymbolMarginRule {
  readonly symbol: string;
  readonly requiredMarginPercent: string;
  readonly maintMarginPercent: string;
  readonly maxLeverage: number;
  readonly liquidationFee: string;
  readonly tickSize: string;
  readonly stepSize: string;
}

export interface OpenPositionInput {
  readonly rule: SymbolMarginRule;
  readonly side: Side;
  readonly entry: number;
  readonly notionalUsd: number;
  readonly leverage: number;
  readonly virtualEquityUsd: number;
  readonly maxNotionalFraction: number;
  readonly feeBps: number;
  readonly slippageBps: number;
}

export interface PaperPosition {
  readonly symbol: string;
  readonly side: Side;
  readonly entry: number;
  readonly executionPrice: number;
  readonly quantity: number;
  readonly notionalUsd: number;
  readonly leverage: number;
  readonly initialMarginUsd: number;
  readonly maintenanceMarginUsd: number;
  readonly maintenanceRate: number;
  readonly liquidationPrice: number;
  readonly liquidationFeeRate: number;
  readonly feeBps: number;
  readonly slippageBps: number;
  readonly stepSize: string;
  readonly openedAt: string;
  readonly remainingFraction: number;
}

function fail(code: string): never { throw new Error(code); }
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function roundDown(value: number, step: number): number {
  if (!finite(value) || !finite(step) || step <= 0) fail('STEP_INVALID');
  const decimals = (String(step).split('.')[1] || '').length;
  return Number((Math.floor(value / step + 1e-9) * step).toFixed(decimals));
}

export function validateSymbolRule(rule: SymbolMarginRule | null | undefined): SymbolMarginRule {
  if (!rule || typeof rule !== 'object') fail('SYMBOL_RULE_MISSING');
  const required = Number(rule.requiredMarginPercent), maint = Number(rule.maintMarginPercent);
  const liqFee = Number(rule.liquidationFee), maxLev = rule.maxLeverage;
  if (!finite(required) || required <= 0 || !finite(maint) || maint <= 0 || maint >= required) fail('MARGIN_RULE_INVALID');
  if (!finite(liqFee) || liqFee < 0 || liqFee > 0.1) fail('LIQUIDATION_FEE_INVALID');
  if (!finite(maxLev) || maxLev < 1 || maxLev > 125) fail('MAX_LEVERAGE_INVALID');
  // The bracket must agree with the public required-margin percent; never accept a caller-invented bracket.
  const expectedMax = Math.round((100 / required) * 1e6) / 1e6;
  if (!finite(expectedMax) || Math.abs(maxLev - expectedMax) > 1e-6) fail('LEVERAGE_RULE_MISMATCH');
  if (typeof rule.tickSize !== 'string' || !/^\d+(\.\d+)?$/.test(rule.tickSize)
    || typeof rule.stepSize !== 'string' || !/^\d+(\.\d+)?$/.test(rule.stepSize)) fail('PRECISION_INVALID');
  return rule;
}

export function openPaperPosition(input: OpenPositionInput, now = new Date().toISOString()): PaperPosition {
  const rule = validateSymbolRule(input.rule);
  if (input.side !== 'LONG' && input.side !== 'SHORT') fail('SIDE_INVALID');
  if (!finite(input.entry) || input.entry <= 0 || !finite(input.notionalUsd) || input.notionalUsd <= 0) fail('ENTRY_INVALID');
  if (!finite(input.leverage) || input.leverage < 1 || input.leverage > rule.maxLeverage) fail('LEVERAGE_EXCEEDS_BRACKET');
  if (!finite(input.virtualEquityUsd) || input.virtualEquityUsd <= 0) fail('EQUITY_INVALID');
  if (!finite(input.maxNotionalFraction) || input.maxNotionalFraction <= 0 || input.maxNotionalFraction > 0.1) fail('EXPOSURE_CAP_INVALID');
  if (!finite(input.feeBps) || input.feeBps < 0 || input.feeBps > 10
    || !finite(input.slippageBps) || input.slippageBps < 0 || input.slippageBps > 10) fail('COST_INVALID');

  // Approved risk cap is checked BEFORE leverage: leverage may only reduce margin.
  if (input.notionalUsd > input.virtualEquityUsd * input.maxNotionalFraction + 1e-6) fail('NOTIONAL_EXPOSURE_EXCEEDED');
  const sign = input.side === 'LONG' ? 1 : -1;
  const executionPrice = input.entry + sign * input.entry * input.slippageBps / 10_000;
  if (!(executionPrice > 0)) fail('EXECUTION_PRICE_INVALID');
  const quantity = roundDown(input.notionalUsd / executionPrice, Number(rule.stepSize));
  if (!(quantity > 0)) fail('QUANTITY_INVALID');
  const notionalUsd = quantity * executionPrice;
  const initialMarginUsd = notionalUsd / input.leverage;
  const maintenanceRate = Number(rule.maintMarginPercent) / 100;
  const maintenanceMarginUsd = notionalUsd * maintenanceRate;
  const feeUsd = notionalUsd * input.feeBps / 10_000;
  if (initialMarginUsd + feeUsd > input.virtualEquityUsd) fail('MARGIN_INSUFFICIENT');
  if (!(initialMarginUsd > maintenanceMarginUsd)) fail('MARGIN_BELOW_MAINTENANCE');
  // Standard isolated-margin liquidation approximation at the public maintenance rate.
  const liquidationPrice = input.side === 'LONG'
    ? executionPrice * (1 - 1 / input.leverage + maintenanceRate)
    : executionPrice * (1 + 1 / input.leverage - maintenanceRate);
  if (!(liquidationPrice > 0)) fail('LIQUIDATION_PRICE_INVALID');
  return { symbol: rule.symbol, side: input.side, entry: input.entry, executionPrice, quantity,
    notionalUsd, leverage: input.leverage, initialMarginUsd, maintenanceMarginUsd, maintenanceRate,
    liquidationPrice, liquidationFeeRate: Number(rule.liquidationFee), feeBps: input.feeBps,
    slippageBps: input.slippageBps, stepSize: rule.stepSize, openedAt: now, remainingFraction: 1 };
}

export function unrealizedPnl(position: PaperPosition, mark: number): number {
  if (!finite(mark) || mark <= 0) fail('MARK_INVALID');
  const sign = position.side === 'LONG' ? 1 : -1;
  return (mark - position.executionPrice) * position.quantity * position.remainingFraction * sign;
}

export function isLiquidated(position: PaperPosition, mark: number): boolean {
  if (!finite(mark) || mark <= 0) fail('MARK_INVALID');
  return position.side === 'LONG' ? mark <= position.liquidationPrice : mark >= position.liquidationPrice;
}

export function fundingPayment(position: PaperPosition, fundingRate: number, hours = 8): number {
  if (!finite(fundingRate) || Math.abs(fundingRate) > 0.1 || !finite(hours) || hours < 0) fail('FUNDING_INVALID');
  const sign = position.side === 'LONG' ? 1 : -1;
  // Long pays positive funding; short receives it.
  return -sign * position.notionalUsd * position.remainingFraction * fundingRate * hours / 8;
}

export interface CloseResult {
  readonly fraction: number;
  readonly quantity: number;
  readonly grossPnlUsd: number;
  readonly feeUsd: number;
  readonly slippageUsd: number;
  readonly netPnlUsd: number;
  readonly remainingFraction: number;
}

export function closePosition(position: PaperPosition, price: number, fraction: number,
  fundingRate = 0): CloseResult {
  if (!finite(price) || price <= 0 || !finite(fraction) || fraction <= 0 || fraction > 1) fail('CLOSE_INVALID');
  const closedFraction = Math.min(fraction, position.remainingFraction);
  const sign = position.side === 'LONG' ? 1 : -1;
  const exitPrice = price - sign * price * position.slippageBps / 10_000;
  if (!(exitPrice > 0)) fail('EXIT_PRICE_INVALID');
  const quantity = roundDown(position.quantity * closedFraction, Number(position.stepSize));
  const closedQty = quantity > 0 ? quantity : position.quantity * closedFraction;
  const notional = closedQty * exitPrice;
  const grossPnlUsd = (exitPrice - position.executionPrice) * closedQty * sign;
  const feeUsd = notional * position.feeBps / 10_000;
  const slippageUsd = Math.abs(price - exitPrice) * closedQty;
  const funding = fundingPayment({ ...position, remainingFraction: closedFraction }, fundingRate);
  const netPnlUsd = grossPnlUsd - feeUsd - slippageUsd + funding;
  return { fraction: closedFraction, quantity: closedQty, grossPnlUsd, feeUsd, slippageUsd,
    netPnlUsd, remainingFraction: Number((position.remainingFraction - closedFraction).toFixed(12)) };
}
