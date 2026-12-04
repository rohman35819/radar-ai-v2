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
import { isPositionSnapshot, isProtectionIntent, redact } from './contracts.mts';
import { MOCK_FUTURES, BINANCE_FUTURES_TESTNET, assertTestnetGuard, assertVenueGuard } from './capability-matrix.mts';
import type { VenueCapabilityMatrix } from './capability-matrix.mts';
import { orderSideForReduce, validateFilters } from './filters.mts';

export interface ExchangeAdapter {
  readonly venue: string;
  capabilities(): VenueCapabilityMatrix;
  readPosition(symbol: string, expectedSide?: Side): Promise<PositionSnapshot>;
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
    const slip = Math.min(10000, Math.max(0, this.faults.gap_slippage_bps ?? 0)) / 10000;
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
const SIGN_RESERVED = new Set(['timestamp', 'recvWindow', 'signature']);

/** Reduce-only/close-position/position-side invariants for protective orders. */
export function assertReduceSemantics(intent: ProtectionIntent, mode: 'one-way' | 'hedge'): void {
  const expected = orderSideForReduce(mode === 'hedge'
    ? (intent.position_side ?? (intent.order_side === 'SELL' ? 'LONG' : 'SHORT'))
    : (intent.order_side === 'SELL' ? 'LONG' : 'SHORT'));
  if (intent.order_side !== expected) throw new Error('REDUCE_SIDE_MISMATCH');
  if (intent.role === 'take_profit' && intent.close_position && intent.quantity > 1) {
    throw new Error('CLOSE_POSITION_WITH_QUANTITY');
  }
  if (intent.role !== 'take_profit') {
    if (intent.close_position && intent.quantity > 1) throw new Error('CLOSE_POSITION_WITH_QUANTITY');
    if (!intent.close_position && !intent.reduce_only) throw new Error('REDUCE_ONLY_REQUIRED');
  }
  if (mode === 'hedge' && (intent.position_side !== 'LONG' && intent.position_side !== 'SHORT')) {
    throw new Error('HEDGE_POSITION_SIDE_REQUIRED');
  }
  if (mode === 'one-way' && intent.position_side !== null) throw new Error('ONE_WAY_POSITION_SIDE_FORBIDDEN');
}

/** Binance USD-M Futures TESTNET signed adapter. Order path is gated off by default. */
export class BinanceFuturesTestnetAdapter implements ExchangeAdapter {
  readonly venue = 'binance-usd-m-futures';
  private readonly baseUrl: string;
  private readonly environment: 'testnet';
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly allowOrders: boolean;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly recvWindowMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly driftToleranceMs: number;
  private clockOffsetMs = 0;
  private lastClockSyncMs = 0;

  constructor(config: {
    readonly baseUrl: string;
    readonly environment: 'testnet';
    readonly apiKey: string;
    readonly apiSecret: string;
    readonly allowOrders?: boolean;
    readonly fetchImpl?: FetchLike;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly recvWindow_ms?: number;
    readonly max_retries?: number;
    readonly retry_base_ms?: number;
    readonly clock_drift_tolerance_ms?: number;
  }) {
    // Runtime check (not just a TS type): JS callers must not pass 'mock'/'live'
    // to the network adapter as a way around the venue guard.
    if (config.environment !== 'testnet') throw new Error('ENVIRONMENT_GUARD: only testnet is allowed here');
    assertVenueGuard({ environment: config.environment, baseUrl: config.baseUrl });
    if (!config.apiKey || !config.apiSecret) throw new Error('TESTNET_CREDENTIALS_REQUIRED');
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.environment = config.environment;
    this.apiKey = config.apiKey;
    this.apiSecret = config.apiSecret;
    this.allowOrders = config.allowOrders ?? false;
    this.fetchImpl = config.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = config.now ?? Date.now;
    this.sleep = config.sleep ?? (async (ms) => { await new Promise<void>((r) => setTimeout(r, ms)); });
    this.recvWindowMs = config.recvWindow_ms ?? 5000;
    this.maxRetries = config.max_retries ?? 2;
    this.retryBaseMs = config.retry_base_ms ?? 250;
    this.driftToleranceMs = config.clock_drift_tolerance_ms ?? 5000;
    if (this.recvWindowMs < 1000 || this.recvWindowMs > 60000) throw new Error('INVALID_RECV_WINDOW');
  }

  capabilities(): VenueCapabilityMatrix { return BINANCE_FUTURES_TESTNET; }

  /** HMAC over the exact query string that is sent; no parameter is added afterwards. */
  private async sign(params: Record<string, string | number | boolean>): Promise<string> {
    if (params.signature !== undefined) throw new Error('SIGN_RESERVED_PARAM:signature');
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
    const allowed = ['/fapi/v1/time', '/fapi/v2/positionRisk', '/fapi/v1/openAlgoOrders',
      '/fapi/v1/exchangeInfo', '/fapi/v1/algoOrder'];
    if (!allowed.includes(path)) throw new Error('PATH_NOT_ALLOWED');
  }

  /** Server-time sync bounds clock drift so a skewed worker cannot sign stale requests. */
  private async syncClock(): Promise<void> {
    if (this.lastClockSyncMs !== 0 && this.now() - this.lastClockSyncMs < 60000) return;
    const body = await this.signedRequest('GET', '/fapi/v1/time');
    const serverTime = Number(body.serverTime);
    if (!Number.isFinite(serverTime) || serverTime <= 0) throw new Error('INVALID_SERVER_TIME');
    const drift = serverTime - this.now();
    if (Math.abs(drift) > this.driftToleranceMs) throw new Error('CLOCK_DRIFT_TOO_LARGE');
    this.clockOffsetMs = drift;
    this.lastClockSyncMs = this.now();
  }

  private async signedRequest(method: 'GET' | 'POST' | 'DELETE', path: string,
    params: Record<string, string | number | boolean> = {}): Promise<Record<string, unknown>> {
    this.assertPath(path);
    for (const [k, v] of Object.entries(params)) {
      if (SIGN_RESERVED.has(k)) throw new Error(`SIGN_RESERVED_PARAM:${k}`);
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('SIGN_NON_FINITE_PARAM');
    }
    if (path !== '/fapi/v1/time') await this.syncClock();
    let response: Response | null = null;
    let body: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      // RecvWindow and timestamp are re-signed on every retry (no stale replay).
      const query = await this.sign({ ...params, timestamp: this.now() + this.clockOffsetMs,
        recvWindow: this.recvWindowMs });
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}?${query}`, {
          method, headers: { 'X-MBX-APIKEY': this.apiKey }, signal: AbortSignal.timeout(8000),
        });
      } catch (error) {
        // Ambiguous transport failure: never auto-retry a possible order submit.
        throw new Error(`EXCHANGE_NETWORK_ERROR: ${redact({ message: String(error) })}`);
      }
      try { body = await response.json(); }
      catch { throw new Error('EXCHANGE_INVALID_RESPONSE'); }
      const obj = body as Record<string, unknown>;
      const rateLimited = response.status === 429 || response.status === 418 || obj.code === -1003;
      if (!rateLimited) break;
      if (attempt >= this.maxRetries) throw new Error('RATE_LIMIT_RETRIES_EXHAUSTED');
      const header = response.headers?.get?.('retry-after');
      const retryAfter = header === null || header === undefined || header === '' ? Number.NaN : Number(header);
      const delay = Number.isFinite(retryAfter) && retryAfter >= 0
        ? retryAfter * 1000 : this.retryBaseMs * (2 ** attempt);
      await this.sleep(delay);
    }
    if (response === null || !response.ok) {
      const obj = (body ?? {}) as Record<string, unknown>;
      throw new Error(`EXCHANGE_REJECTED: ${redact({ status: response?.status, code: obj.code, msg: obj.msg })}`);
    }
    return Array.isArray(body) ? { list: body } : body as Record<string, unknown>;
  }

  async readPosition(symbol: string, expectedSide?: Side): Promise<PositionSnapshot> {
    const body = await this.signedRequest('GET', '/fapi/v2/positionRisk', { symbol });
    const list = (body.list ?? []) as Record<string, unknown>[];
    const row = list.find((r) => String(r.symbol) === symbol);
    if (!row) throw new Error('POSITION_ROW_MISSING');
    const amount = Number(row.positionAmt);
    if (!Number.isFinite(amount)) throw new Error('INVALID_POSITION_AMOUNT');
    if (amount === 0 && expectedSide === undefined) throw new Error('AMBIGUOUS_FLAT_POSITION');
    const side: Side = amount === 0 ? expectedSide as Side : amount > 0 ? 'LONG' : 'SHORT';
    const marginType = String(row.marginType ?? 'isolated').toLowerCase();
    const snapshot: PositionSnapshot = {
      symbol, side,
      position_mode: this.environment === 'testnet' && String(row.positionSide ?? '').toUpperCase() === 'BOTH' ? 'hedge' : 'one-way',
      margin_mode: marginType === 'cross' ? 'cross' : 'isolated',
      quantity: Math.abs(amount), entry_price: Number(row.entryPrice),
      mark_price: Number(row.markPrice), last_price: Number(row.markPrice),
      liquidation_price: Number(row.liquidationPrice) > 0 ? Number(row.liquidationPrice) : null,
      observed_at: new Date(Number(row.time ?? Date.now()) || Date.now()).toISOString(),
      source: 'binance-testnet-positionRisk',
    };
    if (!isPositionSnapshot(snapshot)) throw new Error('INVALID_EXCHANGE_POSITION_SNAPSHOT');
    return snapshot;
  }

  async readOpenOrders(symbol: string): Promise<readonly ProtectiveOrderSnapshot[]> {
    const body = await this.signedRequest('GET', '/fapi/v1/openAlgoOrders', { symbol });
    const list = (body.list ?? []) as Record<string, unknown>[];
    return list.filter((row) => /STOP_MARKET|TAKE_PROFIT_MARKET|TRAILING/.test(String(row.type)))
      .map((row) => {
        const type = String(row.type);
        const client = String(row.clientOrderId ?? row.clientAlgoId ?? '');
        const role = type === 'TRAILING_STOP_MARKET' || /trailing/i.test(client) ? 'trailing_stop'
          : type === 'TAKE_PROFIT_MARKET' ? 'take_profit'
            : /runner/i.test(client) ? 'runner_stop' : 'stop_loss';
        const origin = String(row.positionSide ?? '').toUpperCase();
        const trigger = Number(row.triggerPrice ?? row.stopPrice ?? row.activatePrice);
        return { order_id: String(row.algoId ?? row.orderId ?? ''), client_order_id: client, role,
          quantity: Math.max(0, Number(row.origQty ?? row.quantity ?? 0) - Number(row.executedQty ?? 0)),
          trigger_price: trigger, status: 'NEW' as const,
          reduce_only: row.reduceOnly === true, close_position: row.closePosition === true,
          position_side: origin === 'LONG' || origin === 'SHORT' ? origin as Side : null,
          working_type: String(row.workingType) === 'CONTRACT_PRICE' ? 'CONTRACT_PRICE' as const : 'MARK_PRICE' as const,
          acknowledged_at: new Date(Number(row.time ?? row.createTime ?? Date.now()) || Date.now()).toISOString() };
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
    if (!isProtectionIntent(intent)) throw new Error('INVALID_PROTECTION_INTENT');
    if (!intent.reduce_only && !intent.close_position) throw new Error('NOT_A_REDUCE_ONLY_INTENT');
    assertReduceSemantics(intent, intent.position_side === null ? 'one-way' : 'hedge');
    // Conditional/trailing orders must use the Algo Order API since 2025-12-09.
    const type = intent.role === 'take_profit' ? 'TAKE_PROFIT_MARKET'
      : intent.role === 'trailing_stop' && intent.callback_rate !== null ? 'TRAILING_STOP_MARKET'
        : 'STOP_MARKET';
    const params: Record<string, string | number | boolean> = {
      algoType: 'CONDITIONAL',
      symbol: intent.symbol,
      side: intent.order_side,
      type,
      workingType: intent.working_type,
      newClientOrderId: intent.client_order_id,
    };
    if (type === 'TRAILING_STOP_MARKET') {
      if (intent.activate_price === null || intent.callback_rate === null) throw new Error('TRAILING_PARAMS_REQUIRED');
      params.activatePrice = intent.activate_price;
      params.callbackRate = intent.callback_rate;
    } else {
      params.triggerPrice = intent.trigger_price;
    }
    if (intent.close_position) params.closePosition = 'true';
    else {
      params.quantity = intent.quantity;
      // reduceOnly cannot be sent in hedge mode; opposite positionSide is the
      // venue's reduce semantics there.
      if (intent.position_side === null && intent.reduce_only) params.reduceOnly = 'true';
    }
    if (intent.position_side !== null) params.positionSide = intent.position_side;
    let body: Record<string, unknown>;
    try {
      body = await this.signedRequest('POST', '/fapi/v1/algoOrder', params);
    } catch (error) {
      const message = String(error);
      const rateLimited = message.includes('RATE_LIMIT_RETRIES_EXHAUSTED') || message.includes('code=-1003')
        || message.includes('code: -1003');
      return { client_order_id: intent.client_order_id, order_id: null, status: 'rejected', order_state: 'REJECTED',
        filled_quantity: 0, reason_code: rateLimited ? 'RATE_LIMIT_RETRIES_EXHAUSTED' : 'EXCHANGE_REJECTED',
        observed_at: new Date().toISOString(),
        classification: rateLimited ? 'exchange_timeout' : 'exchange_rejected' };
    }
    return { client_order_id: intent.client_order_id,
      order_id: body.orderId === undefined ? null : String(body.orderId),
      status: 'accepted', order_state: 'NEW', filled_quantity: Number(body.executedQty ?? 0),
      reason_code: null, observed_at: new Date().toISOString(), classification: 'acknowledged' };
  }

  async cancel(orderId: string, clientOrderId: string, symbol: string): Promise<ExchangeAck> {
    assertTestnetGuard({ environment: this.environment, baseUrl: this.baseUrl, allowOrders: this.allowOrders });
    try {
      await this.signedRequest('DELETE', '/fapi/v1/algoOrder', { symbol, algoId: orderId });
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
    activate_price: null,
    callback_rate: null,
    policy_id: config.policy_id,
    policy_version: 1,
    generation: config.generation,
    replace_of_order_id: config.replace_of_order_id ?? null,
    created_at: config.at,
    reason: config.reason,
  };
}

/**
 * Exchange-hosted TRAILING_STOP_MARKET (Binance Algo Order API).
 * `activate_price` is the price at which trailing starts; `trigger_price`
 * mirrors it so the deterministic validator can still check monotonicity.
 */
export function nativeTrailingIntent(config: {
  readonly client_order_id: string;
  readonly policy_id: string;
  readonly symbol: string;
  readonly side: Side;
  readonly position_mode: 'one-way' | 'hedge';
  readonly quantity: number;
  readonly activate_price: number;
  readonly callback_rate: number;
  readonly generation: number;
  readonly at: string;
  readonly reason: string;
  readonly replace_of_order_id?: string | null;
}): ProtectionIntent {
  if (!Number.isFinite(config.callback_rate) || config.callback_rate < 0.1 || config.callback_rate > 20) {
    throw new Error('INVALID_NATIVE_TRAILING_CALLBACK_RATE');
  }
  const intent = reduceIntent({ client_order_id: config.client_order_id, policy_id: config.policy_id,
    symbol: config.symbol, side: config.side, position_mode: config.position_mode, role: 'trailing_stop',
    quantity: config.quantity, trigger_price: config.activate_price, close_position: false,
    generation: config.generation, at: config.at, reason: config.reason,
    replace_of_order_id: config.replace_of_order_id ?? null });
  return { ...intent, activate_price: config.activate_price, callback_rate: config.callback_rate };
}
