/**
 * Deterministic paper accounting and ledger reconciliation (Divisi 03/05/07).
 * Pure functions: no network, no credentials, no order submission. All outputs
 * are fail-closed on malformed or bounded-input-violating data.
 */
import type { PaperFill, PaperIntent } from './durable-store.mts';

export interface ExecutionCost {
  readonly execution_price: number;
  readonly fee_usd: number;
  readonly slippage_usd: number;
}

export interface AccountSummary {
  readonly starting_cash_usd: number;
  readonly cash_usd: number;
  readonly fees_usd: number;
  readonly slippage_usd: number;
  readonly realised_pnl_usd: number;
  readonly open_notional_usd: number;
  readonly equity_usd: number;
  readonly fill_count: number;
}

export interface PaperPositionLedger {
  readonly open_positions: readonly { readonly symbol: string; readonly quantity: number; readonly weighted_entry_price: number }[];
  readonly unrealized_pnl_usd: number;
  readonly realised_pnl_usd: number;
  readonly fees_usd: number;
  readonly slippage_usd: number;
  readonly cash_usd: number;
  readonly equity_usd: number;
}

export interface LedgerReconciliation {
  readonly matched: readonly string[];
  readonly missing: readonly string[];
  readonly unexpected: readonly string[];
  readonly mismatched: readonly { intent_id: string; fields: readonly string[] }[];
  readonly balanced: boolean;
}

function finitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Side-aware cost helper; PaperExecutionEngine remains authoritative for sizing and state. */
export function computeExecution(
  referencePrice: number, quantity: number, side: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT',
  feeBps: number, slippageBps: number, positionSide: 'LONG' | 'SHORT' = 'LONG',
): ExecutionCost | null {
  if (!finitePositive(referencePrice) || !finitePositive(quantity)
    || (side !== 'ENTRY_LONG' && side !== 'ENTRY_SHORT' && side !== 'EXIT')
    || (positionSide !== 'LONG' && positionSide !== 'SHORT')
    || typeof feeBps !== 'number' || !Number.isFinite(feeBps) || feeBps < 0 || feeBps > 10
    || typeof slippageBps !== 'number' || !Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps > 10) {
    return null;
  }
  const slip = slippageBps / 10_000;
  const fee = feeBps / 10_000;
  const adverseUp = side === 'ENTRY_LONG' || (side === 'EXIT' && positionSide === 'SHORT');
  const executionPrice = Math.round(referencePrice * (adverseUp ? 1 + slip : 1 - slip) * 1e10) / 1e10;
  const feeUsd = Math.round(executionPrice * quantity * fee * 1e8) / 1e8;
  const slippageUsd = Math.round(Math.abs(executionPrice - referencePrice) * quantity * 1e8) / 1e8;
  if (![executionPrice, feeUsd, slippageUsd].every((value) => Number.isFinite(value) && value >= 0)) return null;
  return { execution_price: executionPrice, fee_usd: feeUsd, slippage_usd: slippageUsd };
}

function isFill(value: unknown): value is PaperFill {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const f = value as Record<string, unknown>;
  return typeof f.fill_id === 'string' && typeof f.intent_id === 'string'
    && (f.side === 'ENTRY_LONG' || f.side === 'ENTRY_SHORT' || f.side === 'EXIT')
    && finitePositive(f.quantity) && finitePositive(f.reference_price) && finitePositive(f.execution_price)
    && typeof f.fee_usd === 'number' && Number.isFinite(f.fee_usd) && f.fee_usd >= 0
    && typeof f.slippage_usd === 'number' && Number.isFinite(f.slippage_usd) && f.slippage_usd >= 0
    && typeof f.realized_pnl_usd === 'number' && Number.isFinite(f.realized_pnl_usd);
}

/** Isolated-margin summary: reserve/release margin, book gross PnL and deduct each fill fee once. */
export function summarizeAccount(fills: readonly unknown[], startingCashUsd: number): AccountSummary | null {
  if (!Array.isArray(fills) || fills.length > 500 || !finitePositive(startingCashUsd) || !fills.every(isFill)) return null;
  const seen = new Set<string>();
  let cash = startingCashUsd;
  let fees = 0;
  let slippage = 0;
  let realised = 0;
  let entryNotional = 0;
  let exitNotional = 0;
  let openQuantity = 0;
  for (const fill of fills) {
    if (seen.has(fill.fill_id)) return null;
    seen.add(fill.fill_id);
    const notional = fill.execution_price * fill.quantity;
    if (!Number.isFinite(notional) || notional <= 0) return null;
    const isEntry = fill.side === 'ENTRY_LONG' || fill.side === 'ENTRY_SHORT';
    const margin = typeof fill.margin_usd === 'number' && fill.margin_usd > 0 ? fill.margin_usd : notional;
    cash += isEntry ? -(margin + fill.fee_usd) : (margin + fill.realized_pnl_usd - fill.fee_usd);
    fees += fill.fee_usd;
    slippage += fill.slippage_usd;
    realised += fill.realized_pnl_usd;
    if (isEntry) { entryNotional += notional; openQuantity += fill.quantity; }
    else { exitNotional += notional; openQuantity -= fill.quantity; }
    if (![cash, fees, slippage, realised, entryNotional, exitNotional, openQuantity].every(Number.isFinite)) return null;
  }
  if (openQuantity < -1e-9) return null;
  const openNotional = openQuantity > 1e-9 ? Math.max(0, entryNotional - exitNotional) : 0;
  const openMargin = fills.reduce((total, fill) => total + ((fill.side === 'ENTRY_LONG' || fill.side === 'ENTRY_SHORT')
    ? (typeof fill.margin_usd === 'number' && fill.margin_usd > 0 ? fill.margin_usd : fill.execution_price * fill.quantity)
    : -(typeof fill.margin_usd === 'number' && fill.margin_usd > 0 ? fill.margin_usd : fill.execution_price * fill.quantity)), 0);
  return {
    starting_cash_usd: startingCashUsd,
    cash_usd: cash,
    fees_usd: fees,
    slippage_usd: slippage,
    realised_pnl_usd: realised - fees,
    open_notional_usd: Math.max(0, openNotional),
    equity_usd: cash + Math.max(0, openMargin),
    fill_count: fills.length,
  };
}

/** Compares durable intents against durable fills by intent_id and side. */
export function reconcileLedger(intents: readonly unknown[], fills: readonly unknown[]): LedgerReconciliation | null {
  if (!Array.isArray(intents) || !Array.isArray(fills) || intents.length > 500 || fills.length > 500) return null;
  const validIntents = intents.filter((value): value is PaperIntent => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const i = value as Record<string, unknown>;
    return typeof i.idempotency_key === 'string' && typeof i.intent_id === 'string'
      && (i.side === 'ENTRY_LONG' || i.side === 'ENTRY_SHORT' || i.side === 'EXIT') && finitePositive(i.reference_price);
  });
  if (validIntents.length !== intents.length || !fills.every(isFill)) return null;
  const byIntent = new Map(validIntents.map((intent) => [intent.intent_id, intent]));
  const seenFills = new Set<string>();
  const matched: string[] = [];
  const unexpected: string[] = [];
  const mismatched: { intent_id: string; fields: string[] }[] = [];
  for (const fill of fills) {
    if (seenFills.has(fill.intent_id)) {
      mismatched.push({ intent_id: fill.intent_id, fields: ['duplicate_fill'] });
      continue;
    }
    seenFills.add(fill.intent_id);
    const intent = byIntent.get(fill.intent_id);
    if (!intent) { unexpected.push(fill.intent_id); continue; }
    const fields: string[] = [];
    if (intent.side !== fill.side) fields.push('side');
    if (intent.symbol !== fill.symbol) fields.push('symbol');
    if (intent.reference_price !== fill.reference_price) fields.push('reference_price');
    if (fields.length > 0) mismatched.push({ intent_id: intent.intent_id, fields });
    else matched.push(intent.intent_id);
  }
  const missing = validIntents.map((intent) => intent.intent_id).filter((id) => !seenFills.has(id));
  const balanced = missing.length === 0 && unexpected.length === 0 && mismatched.length === 0;
  return { matched: matched.sort(), missing: missing.sort(), unexpected: unexpected.sort(), mismatched, balanced };
}

interface OpenLot { quantity: number; price: number; symbol: string; side: 'LONG' | 'SHORT'; margin: number; entryFee: number; feeRate: number; slippageRate: number; }

/** FIFO position ledger: realised PnL on exit, unrealised PnL from supplied marks. */
export function computePositionLedger(
  fills: readonly unknown[], marks: Readonly<Record<string, unknown>>, startingCashUsd: number,
): PaperPositionLedger | null {
  if (!Array.isArray(fills) || fills.length > 500 || !finitePositive(startingCashUsd) || !fills.every(isFill)) return null;
  const lots: OpenLot[] = [];
  let cash = startingCashUsd;
  let realised = 0;
  let fees = 0;
  let slippage = 0;
  const seen = new Set<string>();
  for (const fill of fills) {
    if (seen.has(fill.fill_id)) return null;
    seen.add(fill.fill_id);
    const notional = fill.execution_price * fill.quantity;
    if (!Number.isFinite(notional) || notional <= 0) return null;
    fees += fill.fee_usd;
    slippage += fill.slippage_usd;
    if (fill.side === 'ENTRY_LONG' || fill.side === 'ENTRY_SHORT') {
      const margin = typeof fill.margin_usd === 'number' && fill.margin_usd > 0 ? fill.margin_usd : notional;
      cash -= margin + fill.fee_usd;
      lots.push({ quantity: fill.quantity, price: fill.execution_price, symbol: fill.symbol,
        side: fill.side === 'ENTRY_LONG' ? 'LONG' : 'SHORT', margin, entryFee: fill.fee_usd,
        feeRate: fill.execution_price * fill.quantity > 0 ? fill.fee_usd / (fill.execution_price * fill.quantity) : 0,
        slippageRate: fill.reference_price * fill.quantity > 0 ? fill.slippage_usd / (fill.reference_price * fill.quantity) : 0 });
      continue;
    }
    let remaining = fill.quantity;
    while (remaining > 1e-9) {
      const lotIndex = lots.findIndex((candidate) => candidate.symbol === fill.symbol);
      const lot = lots[lotIndex];
      if (!lot) return null;
      const used = Math.min(remaining, lot.quantity);
      const ratio = used / lot.quantity;
      const releasedMargin = lot.margin * ratio;
      const entryFee = lot.entryFee * ratio;
      const gross = (fill.execution_price - lot.price) * used * (lot.side === 'LONG' ? 1 : -1);
      cash += releasedMargin + gross;
      realised += gross - entryFee;
      lot.margin -= releasedMargin;
      lot.entryFee -= entryFee;
      lot.quantity -= used;
      remaining -= used;
      if (lot.quantity <= 1e-9) lots.splice(lotIndex, 1);
      continue;
    }
    cash -= fill.fee_usd;
    realised -= fill.fee_usd;
  }
  let unrealised = 0;
  const open: { symbol: string; quantity: number; weighted_entry_price: number }[] = [];
  const grouped = new Map<string, { quantity: number; cost: number }>();
  for (const lot of lots) {
    const mark = marks[lot.symbol];
    if (!finitePositive(mark)) return null;
    const liquidationPrice = Math.round(mark * (lot.side === 'LONG' ? 1 - lot.slippageRate : 1 + lot.slippageRate) * 1e10) / 1e10;
    const estimatedExitFee = Math.round(liquidationPrice * lot.quantity * lot.feeRate * 1e8) / 1e8;
    unrealised += (liquidationPrice - lot.price) * lot.quantity * (lot.side === 'LONG' ? 1 : -1) - estimatedExitFee;
    const entry = grouped.get(lot.symbol) ?? { quantity: 0, cost: 0 };
    entry.quantity += lot.quantity;
    entry.cost += lot.price * lot.quantity;
    grouped.set(lot.symbol, entry);
  }
  for (const [symbol, entry] of grouped) open.push({
    symbol, quantity: entry.quantity, weighted_entry_price: entry.cost / entry.quantity,
  });
  open.sort((left, right) => left.symbol.localeCompare(right.symbol));
  if (![cash, realised, unrealised, fees, slippage].every(Number.isFinite)) return null;
  const openMargin = lots.reduce((total, lot) => total + lot.margin, 0);
  return {
    open_positions: open, unrealized_pnl_usd: unrealised, realised_pnl_usd: realised,
    fees_usd: fees, slippage_usd: slippage, cash_usd: cash, equity_usd: cash + openMargin + unrealised,
  };
}
