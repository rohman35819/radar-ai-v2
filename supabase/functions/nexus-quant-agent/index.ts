import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createDefaultEngine, TIMEFRAME_META, type Candle, type TimeframeId, type BookTicker, type OrderBook } from "./quant/quantEngine.ts";
import { buildQuantSignal } from "./signal.js";
import {
  assertActiveUsdtPerpetual, checkCrossTimeframeConsistency, parseClosedCandles,
  parseBookTicker, parseOrderBook as parseValidatedOrderBook,
  KNOWN_QUALITY_REASONS, QUALITY_TIMEFRAMES, QUALITY_TIMEFRAME_MS,
} from "./market-data-quality.js";

const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;
const ALLOWED_TIMEFRAMES = new Set(["M5", "M15", "M30", "H1", "H4", "D1", "W1"]);
const BINANCE_INTERVAL_BY_MS: Record<number, string> = {
  300000: "5m", 900000: "15m", 1800000: "30m", 3600000: "1h",
  14400000: "4h", 86400000: "1d", 604800000: "1w",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("PUBLIC_MARKET_DATA_UNAVAILABLE");
  return await response.json();
}

function parseCandles(payload: unknown, intervalMs: number, now: number, options: Record<string, unknown> = {}): Candle[] {
  return parseClosedCandles(payload, intervalMs, now, options) as Candle[];
}

function parseTicker(payload: unknown, symbol: string): BookTicker {
  return parseBookTicker(payload, symbol);
}

function parseOrderBook(payload: unknown): OrderBook {
  return parseValidatedOrderBook(payload);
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
  if (!SYMBOL_PATTERN.test(symbol)) return reply({ error: "SYMBOL_NOT_ALLOWED" }, 400);
  if (!ALLOWED_TIMEFRAMES.has(timeframe)) return reply({ error: "TIMEFRAME_NOT_ALLOWED" }, 400);

  try {
    const interval = TIMEFRAME_META[timeframe as TimeframeId].binanceInterval;
    const intervalMs = ({ "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "4h": 14400000, "1d": 86400000, "1w": 604800000 } as Record<string, number>)[interval];
    if (!intervalMs) return reply({ error: "TIMEFRAME_NOT_SUPPORTED" }, 400);
    const base = "https://fapi.binance.com/fapi/v1";
    const exchangeInfoRequest = fetchJson("https://fapi.binance.com/fapi/v1/exchangeInfo");
    const btcRequest = fetchJson(base + "/klines?symbol=BTCUSDT&interval=" + interval + "&limit=250");
    const ethRequest = fetchJson(base + "/klines?symbol=ETHUSDT&interval=" + interval + "&limit=250");
    const targetRequest = symbol === "BTCUSDT" ? btcRequest : symbol === "ETHUSDT" ? ethRequest
      : fetchJson(base + "/klines?symbol=" + symbol + "&interval=" + interval + "&limit=250");
    const [exchangeInfoRaw, btcRaw, ethRaw, targetRaw, tickerRaw, depthRaw] = await Promise.all([
      exchangeInfoRequest, btcRequest, ethRequest, targetRequest,
      fetchJson(base + "/ticker/bookTicker?symbol=" + symbol),
      fetchJson(base + "/depth?symbol=" + symbol + "&limit=100"),
    ]);
    const now = Date.now();
    assertActiveUsdtPerpetual(exchangeInfoRaw, symbol);
    assertActiveUsdtPerpetual(exchangeInfoRaw, "BTCUSDT");
    assertActiveUsdtPerpetual(exchangeInfoRaw, "ETHUSDT");
    const btc = parseCandles(btcRaw, intervalMs, now), eth = parseCandles(ethRaw, intervalMs, now);
    const candles = parseCandles(targetRaw, intervalMs, now);
    const ticker = parseTicker(tickerRaw, symbol);
    const orderBook = parseOrderBook(depthRaw);

    // HAMBATAN 9: konsistensi enam timeframe untuk simbol target harus lolos
    // sebelum candle/ticker/depth dipakai engine. Fail-closed, public REST Rp0.
    const crossSeries: Record<string, Candle[]> = { [timeframe]: candles };
    const extraTimeframes = QUALITY_TIMEFRAMES.filter((tf: string) => tf !== timeframe);
    const extraRaw = await Promise.all(extraTimeframes.map((tf: string) => {
      const ms = QUALITY_TIMEFRAME_MS[tf] as number;
      const binance = BINANCE_INTERVAL_BY_MS[ms];
      return fetchJson(base + `/klines?symbol=${symbol}&interval=${binance}&limit=3`);
    }));
    extraTimeframes.forEach((tf: string, index: number) => {
      crossSeries[tf] = parseCandles(extraRaw[index], QUALITY_TIMEFRAME_MS[tf] as number, now, {
        minimum: 1, limit: 2,
      });
    });
    const crossQuality = checkCrossTimeframeConsistency(crossSeries, now);
    if (!crossQuality.ok) throw new Error(crossQuality.reasons[0] ?? "CROSS_TIMEFRAME_MISSING");

    const engine = createDefaultEngine();
    const warmupBars = 20;
    // Rebuild the engine's rolling formula history from closed historical bars.
    // Historical evaluations intentionally omit the current order book/ticker to avoid look-ahead bias.
    const warmupStart = Math.max(0, candles.length - warmupBars - 1);
    for (let index = warmupStart; index < candles.length - 1; index += 1) {
      const historicalBar = candles[index]!;
      const historicalNow = historicalBar.openTime + intervalMs;
      const historicalCandles = candles.slice(0, index + 1);
      const historicalBtc = btc.slice(0, index + 1);
      const historicalEth = eth.slice(0, index + 1);
      engine.evaluateAll({
        symbol, timeframe: timeframe as TimeframeId, candles: historicalCandles,
        benchmarkCandles: historicalBtc,
        peerCandles: { BTCUSDT: historicalBtc, ETHUSDT: historicalEth },
        ticker: null, orderBook: null, now: historicalNow,
      });
    }
    const snapshot = engine.evaluateAll({
      symbol, timeframe: timeframe as TimeframeId, candles, benchmarkCandles: btc,
      peerCandles: { BTCUSDT: btc, ETHUSDT: eth }, ticker, orderBook, now,
    });
    const signal = buildQuantSignal({
      snapshot, candles, ticker, now, intervalMs, warmupBars,
      signalThreshold: 0.65, minimumRiskFilter: 0.6, atrMultiplier: 1.8, stopLossPct: 0.015,
    });
    const evaluated = snapshot.formulas.filter((formula) => formula.raw !== null).length;
    return reply({
      schema_version: "quant-agent-result.v1", status: "analysis_complete", symbol, timeframe, as_of: signal.as_of,
      source: "binance-usdm-public-rest",
      engine: {
        formula_count: snapshot.formulas.length, evaluated_count: evaluated,
        unavailable_count: snapshot.formulas.length - evaluated,
        history_ready_count: signal.formula_quality.history_ready_count,
        warmup_bars: warmupBars,
      },
      snapshot: {
        signal_state: signal.signal_state, direction: signal.direction,
        composite_alpha_score: signal.composite_alpha_score,
        risk_filter_strength: signal.risk_filter_strength,
        trade_plan: signal.trade_plan, blockers: signal.blockers,
        formula_quality: signal.formula_quality,
        market_quality: {
          ...signal.market_quality,
          cross_timeframe: {
            ok: crossQuality.ok,
            dispersion: crossQuality.dispersion,
            closes: crossQuality.closes,
            timeframes: QUALITY_TIMEFRAMES,
          },
        },
        diagnostics: {
          realised_volatility: snapshot.diagnostics.realisedVolatility,
          annualised_volatility: snapshot.diagnostics.annualisedVolatility,
          log_return: snapshot.diagnostics.logReturn, momentum: snapshot.diagnostics.momentum,
          ou_kappa: snapshot.diagnostics.ouKappa, ou_half_life: snapshot.diagnostics.ouHalfLife,
          correlation_vs_btc: snapshot.diagnostics.correlation, spread_half_life: snapshot.diagnostics.spreadHalfLife,
          adf_t_stat: snapshot.diagnostics.adfTStat, atr: snapshot.diagnostics.atr,
          microstructure: snapshot.diagnostics.microstructure,
        },
      },
      safety: signal.safety,
      limitations: [
        "Signals and SL/TP levels are deterministic proposals only; they do not create paper, Testnet or live orders.",
        "Public market data only; no private account data, credentials or positions.",
        "Testnet execution still requires a separately approved order-dispatch bridge and dedicated Testnet credentials.",
      ],
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "QUANT_ANALYSIS_FAILED";
    const known = KNOWN_QUALITY_REASONS;
    return reply({ error: known.has(code) || code === "PUBLIC_MARKET_DATA_UNAVAILABLE" ? code : "QUANT_ANALYSIS_FAILED" }, 503);
  }
});
