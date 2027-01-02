export function formatQuantOutput(result, expected = {}) {
  if (!result || result.status !== "analysis_complete") throw new Error("quant_agent_execution_failed");
  if (typeof result.symbol !== "string" || typeof result.timeframe !== "string"
      || (expected.symbol && result.symbol !== expected.symbol)
      || (expected.timeframe && result.timeframe !== expected.timeframe)) {
    throw new Error("quant_agent_result_contract_failed");
  }
  if (!result.snapshot || typeof result.snapshot !== "object" || Array.isArray(result.snapshot)) {
    throw new Error("quant_agent_result_contract_failed");
  }
  const safety = result.safety;
  if (!safety || safety.live_trading !== false || safety.withdrawal !== false ||
      safety.orders_created !== false || safety.testnet_orders_enabled !== false) {
    throw new Error("quant_agent_safety_contract_failed");
  }
  const engine = result.engine && typeof result.engine === "object" ? result.engine : {};
  const snapshot = result.snapshot && typeof result.snapshot === "object" ? result.snapshot : {};
  const summary = {
    symbol: result.symbol,
    timeframe: result.timeframe,
    as_of: result.as_of ?? null,
    formula_count: engine.formula_count ?? null,
    evaluated_count: engine.evaluated_count ?? null,
    history_ready_count: engine.history_ready_count ?? null,
    warmup_bars: engine.warmup_bars ?? null,
    signal_state: snapshot.signal_state ?? "NO_SIGNAL",
    direction: snapshot.direction ?? "NEUTRAL",
    composite_alpha_score: snapshot.composite_alpha_score ?? null,
    risk_filter_strength: snapshot.risk_filter_strength ?? null,
    blockers: Array.isArray(snapshot.blockers) ? snapshot.blockers.slice(0, 12) : [],
    trade_plan: snapshot.trade_plan?.status === "PROPOSAL_ONLY" ? snapshot.trade_plan : null,
    market_quality: snapshot.market_quality ?? null,
    safety: {
      proposal_only: safety.proposal_only === true,
      paper_only: safety.paper_only === true,
      testnet_orders_enabled: false,
      live_trading: false,
      withdrawal: false,
      orders_created: false,
    },
  };
  const detail = "quant.analyze:" + JSON.stringify(summary);
  if (detail.length > 1900) throw new Error("quant_result_too_large");
  return detail;
}
