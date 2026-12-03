/**
 * Exchange adapter boundary (Divisi 03).
 *
 * A deterministic in-memory futures adapter is used for unit/fault-injection
 * tests. The Binance adapter is testnet-only, order-submission-gated, and has
 * no withdrawal capability. All secrets stay in server-side constructor
 * arguments and are never logged or serialized.
 */
import type {
  ExchangeAck, PositionSnapshot, ProtectiveOrderSnapshot, ProtectionIntent,
  Side, SymbolFilters,
} from './contracts.mts';
import { isPositionSnapshot, redact } from './contracts.mts';
import { MOCK_FUTURES, BINANCE_FUTURES_TESTNET, assertTestnetGuard, assertVenueGuard } from './capability-matrix.mts';
import type { VenueCapabilityMatrix } from './capability-matrix.mts';
import { orderSideForReduce, validateFilters } from './filters.mts';

export interface ExchangeAdapter {
  readonly venue: string;
  capabilities(): VenueCapabilityMatrix;
  readPosition(symbol: string, expectedSide?: Side): Promise<PositionSnapshot>;
  listOpenPositions(): Promise<readonly PositionSnapshot[]>;
  readOpenOrders(symbol: string): Promise<readonly ProtectiveOrderSnapshot[]>;
  readFilters(symbol: string): Promise<SymbolFilters>;
  submit(intent: ProtectionIntent): Promise<ExchangeAck>;
  cancel(orderId: string, clientOrderId: string, symbol: string): Promise<ExchangeAck>;
}

export interface SimulatedFaults {
  readonly offline?: boolean;
  readonly ack_timeout?: boolean;
  readonly reject_roles?: readonly string[];
  readonly reject_reason?: string;
  readonly duplicate_acks?: boolean;
  readonly drop_next_cancel?: boolean;
  readonly stale_data?: boolean;
  readonly gap_slippage_bps?: number;
}

interface InternalOrder {
  order_id: string;
  client_order_id: string;
  role: ProtectionIntent['role'];
  order_side: 'BUY' | 'SELL';
  quantity: number;
  trigger_price: number;
  status: 'NEW' | 'FILLED' | 'CANCELED' | 'REJECTED';
  filled_quantity: number;
  reduce_only: boolean;
  close_position: boolean;
  position_side: Side | null;
  working_type: ProtectionIntent['working_type'];
  acknowledged_at: string;
}

export interface SimulatedEvent {
  readonly order_id: string;
  readonly client_order_id: string;
  readonly role: ProtectionIntent['role'];
  readonly fill_price: number;
  readonly quantity: number;
  readonly position_flat: boolean;
}

/** Exchange-hosted orders keep working even when the engine/AI is stopped. */
export class SimulatedFuturesAdapter implements ExchangeAdapter {
  readonly venue = 'mock-futures';
  private position: PositionSnapshot;
  private filters: SymbolFilters;
  private orders: InternalOrder[] = [];
  private faults: SimulatedFaults;
  private now: () => number;
  private sequence = 0;
  private seen = new Map<string, ExchangeAck>();
  private cancels = new Set<string>();
  private duplicate_events = 0;

  constructor(config: {
    readonly position: PositionSnapshot;
    readonly filters: SymbolFilters;
    readonly faults?: SimulatedFaults;
    readonly now?: () => number;
  }) {
    if (!isPositionSnapshot(config.position)) throw new Error('INVALID_SIMULATED_POSITION');
    if (!Number.isFinite(config.filters.tick_size) || config.filters.tick_size <= 0) throw new Error('INVALID_SIMULATED_FILTERS');
    this.position = config.position;
    this.filters = config.filters;
    this.faults = config.faults ?? {};
    this.now = config.now ?? Date.now;
  }

  capabilities(): VenueCapabilityMatrix { return MOCK_FUTURES; }

  setFaults(faults: SimulatedFaults): void { this.faults = faults; }
  setOffline(offline: boolean): void { this.faults = { ...this.faults, offline }; }

  /** Simulate actual entry fill size (partial fill) independently of the plan. */
  setFilledQuantity(quantity: number, entryPrice?: number): void {
    if (!Number.isFinite(quantity) || quantity < 0 || quantity > this.position.quantity) throw new Error('INVALID_FILL_QUANTITY');
    this.position = { ...this.position, quantity,
      entry_price: entryPrice === undefined ? this.position.entry_price : entryPrice };
  }

  getPosition(): PositionSnapshot { return this.position; }
  getOpenOrders(): readonly ProtectiveOrderSnapshot[] {
    return this.orders.filter((o) => o.status === 'NEW').map((o) => this.toSnapshot(o));
  }
  getAllOrders(): readonly InternalOrder[] { return this.orders.map((o) => ({ ...o })); }
  duplicateEventCount(): number { return this.duplicate_events; }
  submitCount(): number { return this.seen.size; }

  async readPosition(symbol: string, expectedSide?: Side): Promise<PositionSnapshot> {
    if (this.faults.offline) throw new Error('EXCHANGE_NETWORK_UNAVAILABLE');
    if (this.position.symbol !== symbol) throw new Error('SYMBOL_MISMATCH');
    if (this.position.quantity === 0 && expectedSide === undefined) throw new Error('AMBIGUOUS_FLAT_POSITION');
    const age = this.faults.stale_data === true ? 60000 : 0;
    return { ...this.position,
      side: this.position.quantity === 0 && expectedSide ? expectedSide : this.position.side,
      observed_at: new Date(this.now() - age).toISOString() };
  }

  async listOpenPositions(): Promise<readonly PositionSnapshot[]> {
    if (this.faults.offline) throw new Error('EXCHANGE_NETWORK_UNAVAILABLE');
    if (this.position.quantity <= 0) return [];
    return [{ ...this.position, observed_at: new Date(this.now()).toISOString() }];
  }

  async readOpenOrders(symbol: string): Promise<readonly ProtectiveOrderSnapshot[]> {
    if (this.faults.offline) throw new Error('EXCHANGE_NETWORK_UNAVAILABLE');
    return this.orders.filter((o) => o.status === 'NEW' && this.position.symbol === symbol).map((o) => this.toSnapshot(o));
  }

  async readFilters(_symbol: string): Promise<SymbolFilters> { return { ...this.filters }; }

  async submit(intent: ProtectionIntent): Promise<ExchangeAck> {
    if (this.faults.offline) throw new Error('EXCHANGE_NETWORK_UNAVAILABLE');
    const prior = this.seen.get(intent.client_order_id);
    if (prior) { this.duplicate_events += 1; return prior; }
    const at = new Date(this.now()).toISOString();
    const reasons = validateFilters(intent, this.filters, this.position, 1);
    const forcedReject = (this.faults.reject_roles ?? []).includes(intent.role);
    let ack: ExchangeAck;
    if (this.faults.ack_timeout) {
      ack = { client_order_id: intent.client_order_id, order_id: null, status: 'timeout', order_state: null,
        filled_quantity: 0, reason_code: 'ACK_TIMEOUT', observed_at: at, classification: 'exchange_timeout' };
    } else if (forcedReject || reasons.length > 0) {
      ack = { client_order_id: intent.client_order_id, order_id: null, status: 'rejected', order_state: 'REJECTED',
        filled_quantity: 0, reason_code: forcedReject ? this.faults.reject_reason ?? 'EXCHANGE_REJECTED' : reasons[0] ?? 'FILTER_REJECTED',
        observed_at: at, classification: 'exchange_rejected' };
    } else {
      this.sequence += 1;
      const orderId = `SIM-${this.sequence}`;
      this.orders.push({ order_id: orderId, client_order_id: intent.client_order_id, role: intent.role,
        order_side: intent.order_side, quantity: intent.quantity, trigger_price: intent.trigger_price,
        status: 'NEW', filled_quantity: 0, reduce_only: intent.reduce_only,
        close_position: intent.close_position, position_side: intent.position_side,
        working_type: intent.working_type, acknowledged_at: at });
      ack = { client_order_id: intent.client_order_id, order_id: orderId, status: 'accepted', order_state: 'NEW',
        filled_quantity: 0, reason_code: null, observed_at: at, classification: 'acknowledged' };
    }
    this.seen.set(intent.client_order_id, ack);
    if (this.faults.duplicate_acks) this.duplicate_events += 1;
    return ack;
  }

  async cancel(orderId: string, clientOrderId: string, _symbol: string): Promise<ExchangeAck> {
    if (this.faults.offline) throw new Error('EXCHANGE_NETWORK_UNAVAILABLE');
    const key = `cancel:${orderId}`;
    const prior = this.seen.get(key);
    if (prior) { this.duplicate_events += 1; return prior; }
    const at = new Date(this.now()).toISOString();
    const order = this.orders.find((o) => o.order_id === orderId);
    if (!order || order.status !== 'NEW') {
      return this.seen.set(key, { client_order_id: clientOrderId, order_id: orderId, status: 'rejected',
        order_state: null, filled_quantity: 0, reason_code: 'UNKNOWN_OR_INACTIVE_ORDER', observed_at: at,
        classification: 'exchange_rejected' }).get(key) as ExchangeAck;
    }
    if (this.faults.drop_next_cancel) {
      this.faults = { ...this.faults, drop_next_cancel: false };
      return this.seen.set(key, { client_order_id: clientOrderId, order_id: orderId, status: 'timeout',
        order_state: 'NEW', filled_quantity: 0, reason_code: 'CANCEL_TIMEOUT', observed_at: at,
        classification: 'exchange_timeout' }).get(key) as ExchangeAck;
    }
    order.status = 'CANCELED';
    return this.seen.set(key, { client_order_id: clientOrderId, order_id: orderId, status: 'accepted',
      order_state: 'CANCELED', filled_quantity: 0, reason_code: null, observed_at: at,
      classification: 'acknowledged' }).get(key) as ExchangeAck;
  }

  /**
   * Move the exchange's own mark price and let exchange-hosted orders trigger.
   * The engine is not called: this is the offline-survival proof.
   */
  applyPrice(price: number, at = this.now()): readonly SimulatedEvent[] {
    if (!Number.isFinite(price) || price <= 0) throw new Error('INVALID_PRICE');
    this.position = { ...this.position, mark_price: price, last_price: price,
      observed_at: new Date(at).toISOString() };
    const events: SimulatedEvent[] = [];
    const slip = (this.faults.gap_slippage_bps ?? 0) / 10000;
    for (const order of this.orders) {
      if (order.status !== 'NEW') continue;
      const isStop = order.role !== 'take_profit';
      const triggered = this.position.side === 'LONG'
        ? (isStop ? price <= order.trigger_price : price >= order.trigger_price)
        : (isStop ? price >= order.trigger_price : price <= order.trigger_price);
      if (!triggered) continue;
      const fillPrice = this.position.side === 'LONG'
        ? order.trigger_price * (isStop ? 1 - slip : 1 + slip)
        : order.trigger_price * (isStop ? 1 + slip : 1 - slip);
      const qty = Math.min(order.quantity, this.position.quantity);
      if (qty <= 0) continue;
      order.filled_quantity = qty;
      order.status = 'FILLED';
      this.position = { ...this.position, quantity: this.position.quantity - qty };
      events.push({ order_id: order.order_id, client_order_id: order.client_order_id, role: order.role,
        fill_price: fillPrice, quantity: qty, position_flat: this.position.quantity === 0 });
    }
    // A flat position must not retain orphan reduce-only protective orders.
    if (this.position.quantity === 0) {
      for (const order of this.orders) if (order.status === 'NEW') order.status = 'CANCELED';
    }
    return events;
  }

  private toSnapshot(order: InternalOrder): ProtectiveOrderSnapshot {
    return { order_id: order.order_id, client_order_id: order.client_order_id, role: order.role,
      quantity: order.quantity - order.filled_quantity, trigger_price: order.trigger_price,
      status: order.status === 'FILLED' ? 'FILLED' : 'NEW', reduce_only: order.reduce_only,
      close_position: order.close_position, position_side: order.position_side,
      working_type: order.working_type, acknowledged_at: order.acknowledged_at };
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Binance USD-M Futures TESTNET signed adapter. Order path is gated off by default. */
export class BinanceFuturesTestnetAdapter implements ExchangeAdapter {
  readonly venue = 'binance-usd-m-futures';
  private readonly baseUrl: string;
  private readonly environment: 'testnet';
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly allowOrders: boolean;
  private readonly fetchImpl: FetchLike;

  constructor(config: {
    readonly baseUrl: string;
    readonly environment: 'testnet';
    readonly apiKey: string;
    readonly apiSecret: string;
    readonly allowOrders?: boolean;
    readonly fetchImpl?: FetchLike;
  }) {
    assertVenueGuard({ environment: config.environment, baseUrl: config.baseUrl });
    if (!config.apiKey || !config.apiSecret) throw new Error('TESTNET_CREDENTIALS_REQUIRED');
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.environment = config.environment;
    this.apiKey = config.apiKey;
    this.apiSecret = config.apiSecret;
    this.allowOrders = config.allowOrders ?? false;
    this.fetchImpl = config.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  capabilities(): VenueCapabilityMatrix { return BINANCE_FUTURES_TESTNET; }

  private async sign(params: Record<string, string | number | boolean>): Promise<string> {
    const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(this.apiSecret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(query));
    const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${query}&signature=${hex}`;
  }

  /** Allowlisted read/order paths only. No withdrawal or account-transfer path exists. */
  private assertPath(path: string): void {
    const allowed = ['/fapi/v2/positionRisk', '/fapi/v1/openOrders', '/fapi/v1/exchangeInfo', '/fapi/v1/order'];
    if (!allowed.includes(path)) throw new Error('PATH_NOT_ALLOWED');
  }

  private async signedRequest(method: 'GET' | 'POST' | 'DELETE', path: string,
    params: Record<string, string | number | boolean> = {}): Promise<Record<string, unknown>> {
    this.assertPath(path);
    const query = await this.sign({ ...params, timestamp: Date.now(), recvWindow: 5000 });
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}?${query}`, {
        method, headers: { 'X-MBX-APIKEY': this.apiKey }, signal: AbortSignal.timeout(8000),
      });
    } catch (error) {
      throw new Error(`EXCHANGE_NETWORK_ERROR: ${redact({ message: String(error) })}`);
    }
    let body: unknown;
    try { body = await response.json(); }
    catch { throw new Error('EXCHANGE_INVALID_RESPONSE'); }
    if (!response.ok) {
      const obj = body as Record<string, unknown>;
      throw new Error(`EXCHANGE_REJECTED: ${redact({ status: response.status, code: obj.code, msg: obj.msg })}`);
    }
    return Array.isArray(body) ? { list: body } : body as Record<string, unknown>;
  }

  private toPositionSnapshot(row: Record<string, unknown>, expectedSide?: Side): PositionSnapshot {
    const symbol = String(row.symbol ?? '');
    const amount = Number(row.positionAmt);
    if (!symbol) throw new Error('POSITION_SYMBOL_MISSING');
    if (!Number.isFinite(amount)) throw new Error('INVALID_POSITION_AMOUNT');
    const rawPositionSide = String(row.positionSide ?? '').toUpperCase();
    const positionMode = rawPositionSide === 'BOTH' ? 'one-way'
      : rawPositionSide === 'LONG' || rawPositionSide === 'SHORT' ? 'hedge' : null;
    if (positionMode === null) throw new Error('INVALID_POSITION_MODE');
    if (amount === 0 && expectedSide === undefined && rawPositionSide === 'BOTH') {
      throw new Error('AMBIGUOUS_FLAT_POSITION');
    }
    const side: Side = rawPositionSide === 'LONG' || rawPositionSide === 'SHORT'
      ? rawPositionSide
      : amount === 0 ? expectedSide as Side : amount > 0 ? 'LONG' : 'SHORT';
    if (expectedSide !== undefined && side !== expectedSide) throw new Error('POSITION_SIDE_MISMATCH');
    const marginType = String(row.marginType ?? 'isolated').toLowerCase();
    const mark = Number(row.markPrice);
    const snapshot: PositionSnapshot = {
      symbol, side, position_mode: positionMode,
      margin_mode: marginType === 'cross' ? 'cross' : 'isolated',
      quantity: Math.abs(amount), entry_price: Number(row.entryPrice),
      mark_price: mark, last_price: mark,
      liquidation_price: Number(row.liquidationPrice) > 0 ? Number(row.liquidationPrice) : null,
      observed_at: new Date(Number(row.time ?? Date.now()) || Date.now()).toISOString(),
      source: 'binance-testnet-positionRisk',
    };
    if (!isPositionSnapshot(snapshot)) throw new Error('INVALID_EXCHANGE_POSITION_SNAPSHOT');
    return snapshot;
  }

  async readPosition(symbol: string, expectedSide?: Side): Promise<PositionSnapshot> {
    const body = await this.signedRequest('GET', '/fapi/v2/positionRisk', { symbol });
    const list = (body.list ?? []) as Record<string, unknown>[];
    const row = list.find((candidate) => {
      if (String(candidate.symbol) !== symbol) return false;
      const rawSide = String(candidate.positionSide ?? '').toUpperCase();
      const amount = Number(candidate.positionAmt);
      const side: Side | null = rawSide === 'LONG' || rawSide === 'SHORT'
        ? rawSide : amount > 0 ? 'LONG' : amount < 0 ? 'SHORT' : expectedSide ?? null;
      return expectedSide === undefined || side === expectedSide;
    });
    if (!row) throw new Error('POSITION_ROW_MISSING');
    return this.toPositionSnapshot(row, expectedSide);
  }

  async listOpenPositions(): Promise<readonly PositionSnapshot[]> {
    const body = await this.signedRequest('GET', '/fapi/v2/positionRisk');
    const list = (body.list ?? []) as Record<string, unknown>[];
    return list.filter((row) => {
      const amount = Number(row.positionAmt);
      return Number.isFinite(amount) && amount !== 0;
    }).map((row) => this.toPositionSnapshot(row));
  }

  async readOpenOrders(symbol: string): Promise<readonly ProtectiveOrderSnapshot[]> {
    const body = await this.signedRequest('GET', '/fapi/v1/openOrders', { symbol });
    const list = (body.list ?? []) as Record<string, unknown>[];
    return list.filter((row) => /STOP_MARKET|TAKE_PROFIT_MARKET|TRAILING/.test(String(row.type)))
      .map((row) => {
        const type = String(row.type);
        const client = String(row.clientOrderId ?? '');
        const role = type === 'TAKE_PROFIT_MARKET' ? 'take_profit'
          : /trailing/i.test(client) ? 'trailing_stop'
            : /runner/i.test(client) ? 'runner_stop' : 'stop_loss';
        const origin = String(row.positionSide ?? '').toUpperCase();
        return { order_id: String(row.orderId), client_order_id: client, role,
          quantity: Math.max(0, Number(row.origQty) - Number(row.executedQty)),
          trigger_price: Number(row.stopPrice), status: 'NEW' as const,
          reduce_only: row.reduceOnly === true, close_position: row.closePosition === true,
          position_side: origin === 'LONG' || origin === 'SHORT' ? origin as Side : null,
          working_type: String(row.workingType) === 'CONTRACT_PRICE' ? 'CONTRACT_PRICE' as const : 'MARK_PRICE' as const,
          acknowledged_at: new Date(Number(row.time ?? Date.now()) || Date.now()).toISOString() };
      });
  }

  async readFilters(symbol: string): Promise<SymbolFilters> {
    const body = await this.signedRequest('GET', '/fapi/v1/exchangeInfo', { symbol });
    const symbols = (body.symbols ?? []) as Record<string, unknown>[];
    const row = symbols.find((s) => String(s.symbol) === symbol);
    if (!row) throw new Error('SYMBOL_FILTER_MISSING');
    const filters = (row.filters ?? []) as Record<string, unknown>[];
    const find = (name: string): Record<string, unknown> => filters.find((f) => f.filterType === name) ?? {};
    const price = find('PRICE_FILTER');
    const lot = find('LOT_SIZE');
    const notional = find('MIN_NOTIONAL');
    return { tick_size: Number(price.tickSize), step_size: Number(lot.stepSize),
      min_quantity: Number(lot.minQty), max_quantity: Number(lot.maxQty),
      min_notional: Number(notional.notional ?? notional.minNotional ?? 0) };
  }

  async submit(intent: ProtectionIntent): Promise<ExchangeAck> {
    assertTestnetGuard({ environment: this.environment, baseUrl: this.baseUrl, allowOrders: this.allowOrders });
    const params: Record<string, string | number | boolean> = {
      symbol: intent.symbol,
      side: intent.order_side === 'BUY' && this.venue === 'binance-usd-m-futures' ? 'BUY' : intent.order_side,
      type: intent.role === 'take_profit' ? 'TAKE_PROFIT_MARKET' : 'STOP_MARKET',
      stopPrice: intent.trigger_price,
      workingType: intent.working_type,
      newClientOrderId: intent.client_order_id,
      timeInForce: 'GTC',
    };
    if (intent.close_position) params.closePosition = 'true';
    else { params.quantity = intent.quantity; params.reduceOnly = 'true'; }
    if (intent.position_side !== null) params.positionSide = intent.position_side;
    let body: Record<string, unknown>;
    try {
      body = await this.signedRequest('POST', '/fapi/v1/order', params);
    } catch (error) {
      return { client_order_id: intent.client_order_id, order_id: null, status: 'rejected', order_state: 'REJECTED',
        filled_quantity: 0, reason_code: 'EXCHANGE_REJECTED', observed_at: new Date().toISOString(),
        classification: 'exchange_rejected' };
    }
    return { client_order_id: intent.client_order_id,
      order_id: body.orderId === undefined ? null : String(body.orderId),
      status: 'accepted', order_state: 'NEW', filled_quantity: Number(body.executedQty ?? 0),
      reason_code: null, observed_at: new Date().toISOString(), classification: 'acknowledged' };
  }

  async cancel(orderId: string, clientOrderId: string, symbol: string): Promise<ExchangeAck> {
    assertTestnetGuard({ environment: this.environment, baseUrl: this.baseUrl, allowOrders: this.allowOrders });
    try {
      await this.signedRequest('DELETE', '/fapi/v1/order', { symbol, orderId });
      return { client_order_id: clientOrderId, order_id: orderId, status: 'accepted', order_state: 'CANCELED',
        filled_quantity: 0, reason_code: null, observed_at: new Date().toISOString(), classification: 'acknowledged' };
    } catch {
      return { client_order_id: clientOrderId, order_id: orderId, status: 'rejected', order_state: null,
        filled_quantity: 0, reason_code: 'CANCEL_FAILED', observed_at: new Date().toISOString(),
        classification: 'exchange_rejected' };
    }
  }
}

/** Build the reduce-side intent with exchange-correct reduce-only semantics. */
export function reduceIntent(config: {
  readonly client_order_id: string;
  readonly policy_id: string;
  readonly symbol: string;
  readonly side: Side;
  readonly position_mode: 'one-way' | 'hedge';
  readonly role: ProtectionIntent['role'];
  readonly quantity: number;
  readonly trigger_price: number;
  readonly close_position: boolean;
  readonly generation: number;
  readonly at: string;
  readonly reason: string;
  readonly replace_of_order_id?: string | null;
  readonly limit_price?: number | null;
  readonly working_type?: 'MARK_PRICE' | 'CONTRACT_PRICE';
}): ProtectionIntent {
  return {
    client_order_id: config.client_order_id,
    symbol: config.symbol,
    role: config.role,
    order_side: orderSideForReduce(config.side),
    position_side: config.position_mode === 'hedge' ? config.side : null,
    quantity: config.close_position ? 1 : config.quantity,
    reduce_only: !config.close_position,
    close_position: config.close_position,
    trigger_price: config.trigger_price,
    limit_price: config.limit_price ?? null,
    working_type: config.working_type ?? 'MARK_PRICE',
    policy_id: config.policy_id,
    policy_version: 1,
    generation: config.generation,
    replace_of_order_id: config.replace_of_order_id ?? null,
    created_at: config.at,
    reason: config.reason,
  };
}
