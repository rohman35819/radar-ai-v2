import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createDefaultEngine, TIMEFRAME_META, type Candle, type TimeframeId, type BookTicker, type OrderBook } from "./quant/quantEngine.ts";

const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ALLOWED_SYMBOLS = new Set(["BTCUSDT", "ETHUSDT"]);
const ALLOWED_TIMEFRAMES = new Set(["M5", "M15", "M30", "H1", "H4", "D1"]);
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("PUBLIC_MARKET_DATA_UNAVAILABLE");
  return await response.json();
}

function parseCandles(payload: unknown, intervalMs: number, now: number): Candle[] {
  if (!Array.isArray(payload)) throw new Error("KLINE_SCHEMA_INVALID");
  const result: Candle[] = [];
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 7) throw new Error("KLINE_SCHEMA_INVALID");
    const openTime = Number(row[0]), open = Number(row[1]), high = Number(row[2]);
    const low = Number(row[3]), close = Number(row[4]), volume = Number(row[5]), closeTime = Number(row[6]);
    if (![openTime, open, high, low, close, volume, closeTime].every(Number.isFinite)
      || openTime <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)) throw new Error("KLINE_VALUE_INVALID");
    if (closeTime < now && closeTime >= openTime + intervalMs - 1) result.push({ openTime, open, high, low, close, volume });
  }
  if (result.length < 120) throw new Error("INSUFFICIENT_CLOSED_CANDLES");
  for (let i = 1; i < result.length; i += 1) {
    if (result[i]!.openTime - result[i - 1]!.openTime !== intervalMs) throw new Error("KLINE_INTERVAL_GAP");
  }
  return result.slice(-250);
}

function parseTicker(payload: unknown, symbol: string): BookTicker {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("BOOK_TICKER_INVALID");
  const row = payload as Record<string, unknown>;
  const bidPrice = Number(row.bidPrice), bidQty = Number(row.bidQty), askPrice = Number(row.askPrice), askQty = Number(row.askQty);
  if (![bidPrice, bidQty, askPrice, askQty].every(Number.isFinite) || bidPrice <= 0 || askPrice <= 0
    || bidQty < 0 || askQty < 0 || askPrice < bidPrice) throw new Error("BOOK_TICKER_INVALID");
  return { symbol, bidPrice, bidQty, askPrice, askQty };
}

function parseOrderBook(payload: unknown): OrderBook {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("ORDER_BOOK_INVALID");
  const row = payload as Record<string, unknown>;
  const parseSide = (side: unknown) => {
    if (!Array.isArray(side) || side.length < 5) throw new Error("ORDER_BOOK_INVALID");
    return side.slice(0, 100).map((level) => {
      if (!Array.isArray(level) || level.length < 2) throw new Error("ORDER_BOOK_INVALID");
      const price = Number(level[0]), qty = Number(level[1]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty < 0) throw new Error("ORDER_BOOK_INVALID");
      return { price, qty };
    });
  };
  return { bids: parseSide(row.bids), asks: parseSide(row.asks) };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply({ error: "POST_REQUIRED" }, 405);
  if (!serviceKey || req.headers.get("authorization") !== "Bearer " + serviceKey) return reply({ error: "FORBIDDEN" }, 403);
  let body: Record<string, unknown>;
  try {
    const value = await req.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) return reply({ error: "INVALID_JSON" }, 400);
    body = value as Record<string, unknown>;
  } catch { return reply({ error: "INVALID_JSON" }, 400); }

  const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "BTCUSDT";
  const timeframe = typeof body.timeframe === "string" ? body.timeframe.toUpperCase() : "H1";
  if (!ALLOWED_SYMBOLS.has(symbol)) return reply({ error: "SYMBOL_NOT_ALLOWED" }, 400);
  if (!ALLOWED_TIMEFRAMES.has(timeframe)) return reply({ error: "TIMEFRAME_NOT_ALLOWED" }, 400);

  try {
    const interval = TIMEFRAME_META[timeframe as TimeframeId].binanceInterval;
    const intervalMs = ({ "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "4h": 14400000, "1d": 86400000 } as Record<string, number>)[interval];
    if (!intervalMs) return reply({ error: "TIMEFRAME_NOT_SUPPORTED" }, 400);
    const now = Date.now(), base = "https://fapi.binance.com/fapi/v1";
    const [btcRaw, ethRaw, tickerRaw, depthRaw] = await Promise.all([
      fetchJson(base + "/klines?symbol=BTCUSDT&interval=" + interval + "&limit=250"),
      fetchJson(base + "/klines?symbol=ETHUSDT&interval=" + interval + "&limit=250"),
      fetchJson(base + "/ticker/bookTicker?symbol=" + symbol),
      fetchJson(base + "/depth?symbol=" + symbol + "&limit=100"),
    ]);
    const btc = parseCandles(btcRaw, intervalMs, now), eth = parseCandles(ethRaw, intervalMs, now);
    const candles = symbol === "BTCUSDT" ? btc : eth;
    const ticker = parseTicker(tickerRaw, symbol);
    const orderBook = parseOrderBook(depthRaw);
    const snapshot = createDefaultEngine().evaluateAll({
      symbol, timeframe: timeframe as TimeframeId, candles, benchmarkCandles: btc,
      peerCandles: { BTCUSDT: btc, ETHUSDT: eth },
      ticker, orderBook, now,
    });
    const evaluated = snapshot.formulas.filter((formula) => formula.raw !== null).length;
    const sourceBarAsOf = new Date(candles[candles.length - 1]!.openTime + intervalMs).toISOString();
    // Signal evaluation time is distinct from the source bar close; the worker
    // validates the generated signal and the market snapshot independently.
    const asOf = new Date(now).toISOString();
    const referencePrice = (ticker.bidPrice + ticker.askPrice) / 2;
    const market = {
      symbol, ticker,
      orderBook: { bids: orderBook.bids.slice(0, 10), asks: orderBook.asks.slice(0, 10) },
      lastPrice: referencePrice, updatedAt: now,
    };
    return reply({
      schema_version: "quant-agent-result.v1", status: "analysis_complete", symbol, timeframe,
      as_of: asOf, generated_at: asOf, source_bar_as_of: sourceBarAsOf, reference_price: referencePrice,
      market,
      source: "binance-usdm-public-rest",
      engine: { formula_count: snapshot.formulas.length, evaluated_count: evaluated, unavailable_count: snapshot.formulas.length - evaluated },
      snapshot: {
        signal_state: "WARMUP_REQUIRED", direction: "NOT_EMITTED", composite_alpha_score: null,
        risk_filter_strength: snapshot.riskFilterStrength,
        diagnostics: {
          realised_volatility: snapshot.diagnostics.realisedVolatility,
          annualised_volatility: snapshot.diagnostics.annualisedVolatility,
          log_return: snapshot.diagnostics.logReturn, momentum: snapshot.diagnostics.momentum,
          ou_kappa: snapshot.diagnostics.ouKappa, ou_half_life: snapshot.diagnostics.ouHalfLife,
          correlation_vs_btc: snapshot.diagnostics.correlation, spread_half_life: snapshot.diagnostics.spreadHalfLife,
          adf_t_stat: snapshot.diagnostics.adfTStat, atr: snapshot.diagnostics.atr,
        },
      },
      safety: { paper_only: true, live_trading: false, withdrawal: false, orders_created: false },
      limitations: [
        "No persisted rolling formula history; this invocation emits no directional signal.",
        "Public market data only; no private account data, credentials or positions.",
        "No paper execution, exchange order or withdrawal capability.",
      ],
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "QUANT_ANALYSIS_FAILED";
    const known = new Set(["PUBLIC_MARKET_DATA_UNAVAILABLE","KLINE_SCHEMA_INVALID","KLINE_VALUE_INVALID","INSUFFICIENT_CLOSED_CANDLES","KLINE_INTERVAL_GAP","BOOK_TICKER_INVALID","ORDER_BOOK_INVALID"]);
    return reply({ error: known.has(code) ? code : "QUANT_ANALYSIS_FAILED" }, 503);
  }
});
