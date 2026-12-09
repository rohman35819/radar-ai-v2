/**
 * Deterministic, fail-closed proposal builder for the Quant scanner.
 *
 * Ported from the `main` signal contract and hardened with Binance PRICE_FILTER
 * tick-size rounding plus explicit geometry/expiry validation. Thresholds are
 * unchanged. This function never creates an order; it only describes a proposal.
 */

const DEFAULT_THRESHOLDS = Object.freeze({
  warmupBars: 20,
  signalThreshold: 0.65,
  minimumRiskFilter: 0.6,
  atrMultiplier: 1.8,
  stopLossPct: 0.015,
  proposalExpiryBars: 12,
});

function finite(value) {
  return Number.isFinite(Number(value));
}

function tickDecimals(tickSize) {
  const text = String(tickSize);
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

function roundToTick(value, tickSize, decimals) {
  return Number((Math.round(value / tickSize) * tickSize).toFixed(decimals));
}

/**
 * @param {{ snapshot: any, candles: any[], ticker: any, now: number, intervalMs: number,
 *   warmupBars?: number, signalThreshold?: number, minimumRiskFilter?: number,
 *   atrMultiplier?: number, stopLossPct?: number, tickSize?: string|number|null,
 *   proposalExpiryBars?: number }} options
 */
export function buildQuantSignal(options) {
  const config = { ...DEFAULT_THRESHOLDS };
  for (const key of Object.keys(DEFAULT_THRESHOLDS)) {
    if (options[key] !== undefined) config[key] = options[key];
  }
  const { snapshot, candles, ticker, now, intervalMs } = options;
  const latest = Array.isArray(candles) && candles.length ? candles[candles.length - 1] : null;
  const asOfMs = latest && finite(latest.openTime) ? Number(latest.openTime) + intervalMs : 0;
  const dataAgeMs = now - asOfMs;
  const dataFresh = Number.isFinite(dataAgeMs) && dataAgeMs >= -30_000 && dataAgeMs <= intervalMs * 2;

  const formulas = Array.isArray(snapshot?.formulas) ? snapshot.formulas : [];
  const formulaCount = formulas.length;
  const evaluatedCount = formulas.filter((item) => item.raw !== null && finite(item.raw)).length;
  const historyReadyCount = formulas.filter((item) => item.raw !== null && finite(item.raw)
    && Number(item.samples) >= config.warmupBars).length;
  const minimumHistoryReady = Math.max(30, Math.ceil(evaluatedCount * 0.55));
  const formulaCoveragePass = formulaCount > 0 && evaluatedCount >= Math.ceil(formulaCount * 0.55);
  const historyPass = historyReadyCount >= minimumHistoryReady;

  const riskFilterStrength = Number(snapshot?.riskFilterStrength);
  const riskPass = finite(riskFilterStrength) && riskFilterStrength >= config.minimumRiskFilter;
  const score = Number(snapshot?.compositeAlphaScore);
  const direction = snapshot?.direction === 'LONG' || snapshot?.direction === 'SHORT' ? snapshot.direction : 'NEUTRAL';
  const directionPass = direction !== 'NEUTRAL' && finite(score) && Math.abs(score) >= config.signalThreshold;

  const micro = snapshot?.diagnostics?.microstructure ?? {};
  const spreadPass = micro.spreadPass === true;
  const liquidityPass = micro.liquidityPass === true;
  const atr = Number(snapshot?.diagnostics?.atr);
  const bid = Number(ticker?.bidPrice), ask = Number(ticker?.askPrice);
  const mid = finite(bid) && finite(ask) && bid > 0 && ask >= bid ? (bid + ask) / 2 : 0;
  const planInputsPass = finite(atr) && atr > 0 && mid > 0;

  const tick = Number(options.tickSize);
  const validTick = finite(tick) && tick > 0 && tickDecimals(options.tickSize) !== null;
  const decimals = validTick ? tickDecimals(options.tickSize) : 0;

  const blockers = [];
  if (!dataFresh) blockers.push('MARKET_DATA_STALE');
  if (!formulaCoveragePass) blockers.push('FORMULA_COVERAGE_INSUFFICIENT');
  if (!historyPass) blockers.push('FORMULA_HISTORY_WARMUP_REQUIRED');
  if (!directionPass) blockers.push('DIRECTION_NOT_CONFIRMED');
  if (!riskPass) blockers.push('RISK_FILTER_REJECTED');
  if (!spreadPass) blockers.push('SPREAD_FILTER_REJECTED');
  if (!liquidityPass) blockers.push('ORDERBOOK_LIQUIDITY_REJECTED');
  if (!planInputsPass) blockers.push('TRADE_PLAN_INPUTS_UNAVAILABLE');
  if (!validTick) blockers.push('TICK_SIZE_UNAVAILABLE');

  const signalReady = blockers.length === 0;
  let tradePlan = null;
  if (signalReady) {
    const riskDistance = Math.max(atr * config.atrMultiplier, mid * config.stopLossPct);
    const sign = direction === 'LONG' ? 1 : -1;
    const price = (value) => roundToTick(value, tick, decimals);
    const entry = price(mid);
    const stopLoss = price(mid - sign * riskDistance);
    const tp1 = price(mid + sign * riskDistance);
    const tp2 = price(mid + sign * riskDistance * 2);
    const tp3 = price(mid + sign * riskDistance * 3);
    const geometryValid = direction === 'LONG'
      ? stopLoss < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3
      : stopLoss > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3;
    if (!geometryValid) {
      blockers.push('TICK_SIZE_ROUNDING_COLLAPSE');
    } else {
      tradePlan = {
        direction,
        reference_entry: entry,
        stop_loss: stopLoss,
        tp1, tp2, tp3,
        risk_distance: price(riskDistance),
        risk_pct: Number((riskDistance / entry).toFixed(8)),
        atr: Number(atr.toFixed(8)),
        risk_reward: { tp1: 1, tp2: 2, tp3: 3 },
        invalidation: { type: 'CLOSED_CANDLE_BEYOND_STOP', reference: stopLoss },
        expires_at: new Date(now + intervalMs * config.proposalExpiryBars).toISOString(),
        method: 'ATR_1.8_OR_1.5PCT_STOP_WITH_1R_2R_3R_TARGETS',
        tick_size: String(options.tickSize),
        status: 'PROPOSAL_ONLY',
      };
    }
  }

  return {
    signal_state: blockers.includes('FORMULA_HISTORY_WARMUP_REQUIRED')
      ? 'WARMUP_REQUIRED' : blockers.length === 0 ? 'SIGNAL_READY' : 'NO_SIGNAL',
    direction,
    composite_alpha_score: finite(score) ? score : null,
    risk_filter_strength: finite(riskFilterStrength) ? riskFilterStrength : null,
    formula_quality: {
      formula_count: formulaCount, evaluated_count: evaluatedCount,
      history_ready_count: historyReadyCount, minimum_history_ready: minimumHistoryReady,
      warmup_bars: config.warmupBars, coverage_pass: formulaCoveragePass,
    },
    market_quality: {
      data_fresh: dataFresh, data_age_ms: dataAgeMs,
      spread_pass: spreadPass, spread_bps: finite(micro.spreadBps) ? Number(micro.spreadBps) : null,
      liquidity_pass: liquidityPass, total_depth_usd: finite(micro.totalDepthUsd) ? Number(micro.totalDepthUsd) : null,
    },
    blockers,
    gate_reasons: blockers.length
      ? blockers.map((code) => ({ code, passed: false }))
      : ['DATA_FRESH', 'FORMULA_COVERAGE', 'FORMULA_HISTORY', 'DIRECTION', 'RISK_FILTER',
        'SPREAD', 'LIQUIDITY', 'TICK_SIZE', 'SL_TP_GEOMETRY'].map((code) => ({ code, passed: true })),
    trade_plan: tradePlan,
    as_of: asOfMs > 0 ? new Date(asOfMs).toISOString() : null,
    safety: {
      proposal_only: true, paper_only: true, testnet_orders_enabled: false,
      live_trading: false, withdrawal: false, orders_created: false,
    },
  };
}
