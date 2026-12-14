import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { createDefaultEngine, TIMEFRAME_META, type Candle, type TimeframeId, type BookTicker, type OrderBook } from "./quant/quantEngine.ts";
import { selectExternalBenchmark } from "./quant/benchmark-input.mts";
import { resolveFuturesSource, futuresUrl } from "./quant/futures-source.mts";
import { buildQuantSignal } from "./signal.js";

const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const db = supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } }) : null;
const ENGINE_VERSION = "quant-engine-b45-v1";
const MIN_READY_SIGNAL_FORMULAS = 20;
const MIN_READY_SIGNAL_WEIGHT_COVERAGE = 0.5;
const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;
const ALLOWED_TIMEFRAMES = new Set(["M5", "M15", "M30", "H1", "H4", "D1", "W1"]);
// Batch42 aligned-pair evaluators require 256 log returns, i.e. 257 closed
// candles. The previous 250-candle fetch made those two registered formulas
// permanently unavailable in this runtime. Supply more data; never lower the
// formula's own validation threshold.
const CANDLE_FETCH_LIMIT = 300;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const FUTURES_MAX_RETRIES = 2;

/** Bounded retry with capped backoff; rate limits and server errors are logged by reason code. */
async function fetchJson(url: string, endpoint: string): Promise<unknown> {
  for (let attempt = 0; attempt <= FUTURES_MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) });
      if (response.status === 429 || response.status >= 500) {
        console.error("QUANT_FUTURES_FETCH_RETRY", endpoint, "HTTP_" + response.status, "attempt=" + attempt);
        if (attempt === FUTURES_MAX_RETRIES) break;
        await new Promise((resolve) => setTimeout(resolve, Math.min(2000, 250 * 2 ** attempt)));
        continue;
      }
      if (!response.ok) throw new Error("PUBLIC_MARKET_DATA_HTTP_" + response.status);
      const payload = await response.json();
      if (payload === null || payload === undefined) throw new Error("PUBLIC_MARKET_DATA_EMPTY");
      return payload;
    } catch (error) {
      if (attempt === FUTURES_MAX_RETRIES) {
        console.error("QUANT_FUTURES_FETCH_FAIL", endpoint, String(error instanceof Error ? error.message : error));
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(2000, 250 * 2 ** attempt)));
    }
  }
  throw new Error("PUBLIC_MARKET_DATA_UNAVAILABLE");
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
  return result.slice(-CANDLE_FETCH_LIMIT);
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

  const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
  const timeframe = typeof body.timeframe === "string" ? body.timeframe.toUpperCase() : "";
  const taskId = typeof body.task_id === "string" ? body.task_id : "";
  const worker = typeof body.worker === "string" ? body.worker : "";
  const fencingToken = typeof body.fencing_token === "number" ? body.fencing_token : 0;
  if (!SYMBOL_PATTERN.test(symbol)) return reply({ error: "SYMBOL_NOT_ALLOWED" }, 400);
  if (!ALLOWED_TIMEFRAMES.has(timeframe)) return reply({ error: "TIMEFRAME_NOT_ALLOWED" }, 400);
  if (!db) return reply({ error: "QUANT_HISTORY_STORE_UNAVAILABLE" }, 503);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(worker) || !Number.isInteger(fencingToken) || fencingToken < 1) {
    return reply({ error: "QUANT_TASK_LEASE_REQUIRED" }, 400);
  }

  try {
    const interval = TIMEFRAME_META[timeframe as TimeframeId].binanceInterval;
    const intervalMs = ({ "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "4h": 14400000, "1d": 86400000, "1w": 604800000 } as Record<string, number>)[interval];
    if (!intervalMs) return reply({ error: "TIMEFRAME_NOT_SUPPORTED" }, 400);
    const now = Date.now();
    const source = resolveFuturesSource({
      RADAR_BINANCE_FUTURES_BASE: Deno.env.get("RADAR_BINANCE_FUTURES_BASE"),
      RADAR_BINANCE_FUTURES_MODE: Deno.env.get("RADAR_BINANCE_FUTURES_MODE"),
    });
    const klineParams = { interval, limit: String(CANDLE_FETCH_LIMIT) };
    const btcRequest = fetchJson(futuresUrl(source, "/fapi/v1/klines", { ...klineParams, symbol: "BTCUSDT" }), "/fapi/v1/klines");
    const ethRequest = fetchJson(futuresUrl(source, "/fapi/v1/klines", { ...klineParams, symbol: "ETHUSDT" }), "/fapi/v1/klines");
    const targetRequest = symbol === "BTCUSDT" ? btcRequest : symbol === "ETHUSDT" ? ethRequest
      : fetchJson(futuresUrl(source, "/fapi/v1/klines", { ...klineParams, symbol }), "/fapi/v1/klines");
    const [btcRaw, ethRaw, targetRaw, tickerRaw, depthRaw, exchangeRaw] = await Promise.all([
      btcRequest, ethRequest, targetRequest,
      fetchJson(futuresUrl(source, "/fapi/v1/ticker/bookTicker", { symbol }), "/fapi/v1/ticker/bookTicker"),
      fetchJson(futuresUrl(source, "/fapi/v1/depth", { symbol, limit: "100" }), "/fapi/v1/depth"),
      fetchJson(futuresUrl(source, "/fapi/v1/exchangeInfo", { symbol }), "/fapi/v1/exchangeInfo"),
    ]);
    const btc = parseCandles(btcRaw, intervalMs, now), eth = parseCandles(ethRaw, intervalMs, now);
    const candles = parseCandles(targetRaw, intervalMs, now);
    const ticker = parseTicker(tickerRaw, symbol);
    const orderBook = parseOrderBook(depthRaw);
    // Never compare a symbol with itself: self-correlation pins several RISK_FILTER
    // formulas to zero and silently suppresses riskFilterStrength.
    const benchmark = selectExternalBenchmark<Candle>({ symbol, series: { BTCUSDT: btc, ETHUSDT: eth } });
    if (!benchmark) throw new Error("QUANT_EXTERNAL_BENCHMARK_UNAVAILABLE");
    const engine = createDefaultEngine();
    const { data: historyRow, error: historyLoadError } = await db.rpc("nexus_load_quant_formula_history", {
      p_symbol: symbol, p_timeframe: timeframe, p_engine_version: ENGINE_VERSION,
    });
    if (historyLoadError || !historyRow || typeof historyRow !== "object") {
      throw new Error("QUANT_HISTORY_LOAD_FAILED");
    }
    const history = historyRow as Record<string, unknown>;
    const revision = typeof history.revision === "number" ? history.revision : Number(history.revision ?? 0);
    if (!Number.isInteger(revision) || revision < 0) throw new Error("QUANT_HISTORY_REVISION_INVALID");
    engine.hydrateHistory(history.history ?? {});
    const sourceBarAsOf = new Date(candles[candles.length - 1]!.openTime + intervalMs).toISOString();
    const previousBarAsOf = typeof history.last_bar_as_of === "string" ? Date.parse(history.last_bar_as_of) : 0;
    const sourceBarTime = Date.parse(sourceBarAsOf);
    if (Number.isFinite(previousBarAsOf) && previousBarAsOf > 0 && sourceBarTime < previousBarAsOf) {
      throw new Error("QUANT_SOURCE_BAR_REGRESSION");
    }
    const isNewSourceBar = !Number.isFinite(previousBarAsOf) || previousBarAsOf === 0 || sourceBarTime > previousBarAsOf;
    const snapshot = engine.evaluateAll({
      symbol, timeframe: timeframe as TimeframeId, candles,
      benchmarkCandles: benchmark.benchmarkCandles,
      peerCandles: benchmark.peerCandles,
      ticker, orderBook, now,
    }, { recordHistory: isNewSourceBar });
    if (isNewSourceBar) {
      const { error: historySaveError } = await db.rpc("nexus_save_quant_formula_history", {
        p_symbol: symbol, p_timeframe: timeframe, p_engine_version: ENGINE_VERSION,
        p_expected_revision: revision, p_last_bar_as_of: sourceBarAsOf,
        p_history: engine.exportHistory(), p_task_id: taskId, p_worker: worker,
        p_fencing_token: fencingToken,
      });
      if (historySaveError) throw new Error("QUANT_HISTORY_SAVE_FAILED");
    }
    const exchangeSymbols = (exchangeRaw as { symbols?: unknown[] })?.symbols;
    const symbolMeta = Array.isArray(exchangeSymbols)
      ? exchangeSymbols.find((item) => item && typeof item === "object"
        && (item as { symbol?: unknown }).symbol === symbol) as { filters?: unknown[] } | undefined
      : undefined;
    const priceFilter = Array.isArray(symbolMeta?.filters)
      ? symbolMeta.filters.find((item) => item && typeof item === "object"
        && (item as { filterType?: unknown }).filterType === "PRICE_FILTER") as { tickSize?: unknown } | undefined
      : undefined;
    const tickSize = typeof priceFilter?.tickSize === "string" ? priceFilter.tickSize : null;
    const signal = buildQuantSignal({ snapshot, candles, ticker, now, intervalMs, tickSize });

    const evaluated = snapshot.formulas.filter((formula) => formula.raw !== null).length;
    const directionalFormulas = snapshot.formulas.filter((formula) => formula.role === "SIGNAL" || formula.role === "RET");
    const readyFormulas = directionalFormulas.filter((formula) => formula.raw !== null
      && formula.samples >= engine.getConfig().minSamples);
    const totalDirectionalWeight = directionalFormulas.reduce((sum, formula) => sum + formula.weight, 0);
    const readyDirectionalWeight = readyFormulas.reduce((sum, formula) => sum + formula.weight, 0);
    const readyWeightCoverage = totalDirectionalWeight > 0 ? readyDirectionalWeight / totalDirectionalWeight : 0;
    const historyReady = readyFormulas.length >= MIN_READY_SIGNAL_FORMULAS
      && readyWeightCoverage >= MIN_READY_SIGNAL_WEIGHT_COVERAGE;
    const signalState = !historyReady ? "WARMUP_REQUIRED"
      : snapshot.direction === "NEUTRAL" ? "NO_DIRECTION" : "RESEARCH_SIGNAL";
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
      benchmark: { symbol: benchmark.benchmarkSymbol, source: benchmark.source, self_excluded: benchmark.selfExcluded },
      tick_size: tickSize,
      signal,
      proposal: signal.trade_plan,
      engine: { formula_count: snapshot.formulas.length, evaluated_count: evaluated, unavailable_count: snapshot.formulas.length - evaluated },
      snapshot: {
        signal_state: signalState,
        direction: historyReady ? snapshot.direction : "NOT_EMITTED",
        composite_alpha_score: historyReady ? snapshot.compositeAlphaScore : null,
        history: {
          engine_version: ENGINE_VERSION, revision, source_bar_as_of: sourceBarAsOf,
          persisted_new_bar: isNewSourceBar, ready_formula_count: readyFormulas.length,
          directional_formula_count: directionalFormulas.length,
          ready_weight_coverage: readyWeightCoverage,
        },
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
        "Directional output is research-only until independent walk-forward/OOS and multiple-testing validation; paper enqueue remains blocked.",
        "Public market data only; no private account data, credentials or positions.",
        "No paper execution, exchange order or withdrawal capability.",
      ],
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "QUANT_ANALYSIS_FAILED";
    const known = new Set(["PUBLIC_MARKET_DATA_UNAVAILABLE","KLINE_SCHEMA_INVALID","KLINE_VALUE_INVALID","INSUFFICIENT_CLOSED_CANDLES","KLINE_INTERVAL_GAP","BOOK_TICKER_INVALID","ORDER_BOOK_INVALID","QUANT_EXTERNAL_BENCHMARK_UNAVAILABLE","QUANT_HISTORY_LOAD_FAILED","QUANT_HISTORY_REVISION_INVALID","QUANT_HISTORY_SAVE_FAILED","QUANT_SOURCE_BAR_REGRESSION"]);
    return reply({ error: known.has(code) ? code : "QUANT_ANALYSIS_FAILED" }, 503);
  }
});
