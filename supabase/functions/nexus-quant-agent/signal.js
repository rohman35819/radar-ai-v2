export function buildQuantSignal({ snapshot, candles, ticker, now, intervalMs, warmupBars = 20, signalThreshold = 0.65, minimumRiskFilter = 0.6, atrMultiplier = 1.8, stopLossPct = 0.015 }) {
  const latest = candles[candles.length - 1];
  const asOfMs = latest ? latest.openTime + intervalMs : 0;
  const dataAgeMs = now - asOfMs;
  const dataFresh = Number.isFinite(dataAgeMs) && dataAgeMs >= -30_000 && dataAgeMs <= intervalMs * 2;
  const formulas = Array.isArray(snapshot.formulas) ? snapshot.formulas : [];
  const formulaCount = formulas.length;
  const evaluatedCount = formulas.filter((item) => item.raw !== null && Number.isFinite(item.raw)).length;
  const historyReadyCount = formulas.filter((item) => item.raw !== null && Number.isFinite(item.raw) && Number(item.samples) >= warmupBars).length;
  const minimumHistoryReady = Math.max(30, Math.ceil(evaluatedCount * 0.55));
  const formulaCoveragePass = formulaCount > 0 && evaluatedCount >= Math.ceil(formulaCount * 0.55);
  const historyPass = historyReadyCount >= minimumHistoryReady;
  const riskFilterStrength = Number(snapshot.riskFilterStrength);
  const riskPass = Number.isFinite(riskFilterStrength) && riskFilterStrength >= minimumRiskFilter;
  const score = Number(snapshot.compositeAlphaScore);
  const direction = snapshot.direction === "LONG" || snapshot.direction === "SHORT" ? snapshot.direction : "NEUTRAL";
  const directionPass = direction !== "NEUTRAL" && Number.isFinite(score) && Math.abs(score) >= signalThreshold;
  const micro = snapshot.diagnostics?.microstructure ?? {};
  const spreadPass = micro.spreadPass === true;
  const liquidityPass = micro.liquidityPass === true;
  const atr = Number(snapshot.diagnostics?.atr);
  const bid = Number(ticker?.bidPrice), ask = Number(ticker?.askPrice);
  const mid = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid ? (bid + ask) / 2 : 0;
  const planInputsPass = Number.isFinite(atr) && atr > 0 && mid > 0;
  const blockers = [];
  if (!dataFresh) blockers.push("MARKET_DATA_STALE");
  if (!formulaCoveragePass) blockers.push("FORMULA_COVERAGE_INSUFFICIENT");
  if (!historyPass) blockers.push("FORMULA_HISTORY_WARMUP_REQUIRED");
  if (!directionPass) blockers.push("DIRECTION_NOT_CONFIRMED");
  if (!riskPass) blockers.push("RISK_FILTER_REJECTED");
  if (!spreadPass) blockers.push("SPREAD_FILTER_REJECTED");
  if (!liquidityPass) blockers.push("ORDERBOOK_LIQUIDITY_REJECTED");
  if (!planInputsPass) blockers.push("TRADE_PLAN_INPUTS_UNAVAILABLE");
  const signalReady = blockers.length === 0;
  let tradePlan = null;
  if (signalReady) {
    const riskDistance = Math.max(atr * atrMultiplier, mid * stopLossPct);
    const sign = direction === "LONG" ? 1 : -1;
    const price = (value) => Number(value.toFixed(8));
    tradePlan = {
      direction,
      reference_entry: price(mid),
      stop_loss: price(mid - sign * riskDistance),
      tp1: price(mid + sign * riskDistance),
      tp2: price(mid + sign * riskDistance * 2),
      tp3: price(mid + sign * riskDistance * 3),
      risk_distance: price(riskDistance),
      method: "ATR_1.8_OR_1.5PCT_STOP_WITH_1R_2R_3R_TARGETS",
      status: "PROPOSAL_ONLY",
    };
  }
  return {
    signal_state: !historyPass ? "WARMUP_REQUIRED" : signalReady ? "SIGNAL_READY" : "NO_SIGNAL",
    direction,
    composite_alpha_score: Number.isFinite(score) ? score : null,
    risk_filter_strength: Number.isFinite(riskFilterStrength) ? riskFilterStrength : null,
    formula_quality: {
      formula_count: formulaCount,
      evaluated_count: evaluatedCount,
      history_ready_count: historyReadyCount,
      minimum_history_ready: minimumHistoryReady,
      warmup_bars: warmupBars,
      coverage_pass: formulaCoveragePass,
    },
    market_quality: {
      data_fresh: dataFresh,
      data_age_ms: dataAgeMs,
      spread_pass: spreadPass,
      spread_bps: Number.isFinite(Number(micro.spreadBps)) ? Number(micro.spreadBps) : null,
      liquidity_pass: liquidityPass,
      total_depth_usd: Number.isFinite(Number(micro.totalDepthUsd)) ? Number(micro.totalDepthUsd) : null,
    },
    blockers,
    trade_plan: tradePlan,
    as_of: Number.isFinite(asOfMs) ? new Date(asOfMs).toISOString() : null,
    safety: { proposal_only: true, paper_only: true, testnet_orders_enabled: false, live_trading: false, withdrawal: false, orders_created: false },
  };
}
