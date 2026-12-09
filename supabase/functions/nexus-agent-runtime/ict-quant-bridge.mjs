/**
 * Fail-closed ICT -> Quant proposal validation. No order execution and no
 * synthetic trade-plan generation; only validates an existing Quant proposal.
 */
const TIMEFRAME_MS = Object.freeze({
  M5: 300000, M15: 900000, M30: 1800000,
  H1: 3600000, H4: 14400000, D1: 86400000, W1: 604800000,
});
export function buildIctQuantIdempotencyKey(signal) {
  if (!signal || !Number.isSafeInteger(Number(signal.id)) || Number(signal.id) <= 0) throw new Error("ICT_RESULT_ID_REQUIRED");
  const symbol = String(signal.symbol || "").toUpperCase();
  const timeframe = String(signal.timeframe || "").toUpperCase();
  const closedAt = Date.parse(signal.closed_candle_at || "");
  if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) throw new Error("ICT_SYMBOL_INVALID");
  if (!TIMEFRAME_MS[timeframe]) throw new Error("ICT_TIMEFRAME_INVALID");
  if (!Number.isFinite(closedAt)) throw new Error("ICT_CLOSED_CANDLE_REQUIRED");
  return "ict-quant:" + signal.id + ":" + symbol + ":" + timeframe + ":" + closedAt;
}
function validPrice(value) { return Number.isFinite(Number(value)) && Number(value) > 0; }
function validatePlan(plan, direction) {
  if (!plan || typeof plan !== "object") return "QUANT_TRADE_PLAN_MISSING";
  const entry = Number(plan.reference_entry), stop = Number(plan.stop_loss);
  const targets = [Number(plan.tp1), Number(plan.tp2), Number(plan.tp3)];
  if (![entry, stop, ...targets].every(validPrice)) return "TRADE_PLAN_PRICE_INVALID";
  const valid = direction === "LONG"
    ? stop < entry && entry < targets[0] && targets[0] < targets[1] && targets[1] < targets[2]
    : stop > entry && entry > targets[0] && targets[0] > targets[1] && targets[1] > targets[2];
  if (!valid) return "TRADE_PLAN_GEOMETRY_INVALID";
  const rr = plan.risk_reward;
  if (!rr || Number(rr.tp1) < 1 || Number(rr.tp2) < 2 || Number(rr.tp3) < 3) return "TRADE_PLAN_RISK_REWARD_INVALID";
  return null;
}
export function evaluateIctQuantProposal({ ictSignal, quantResult, now = Date.now() }) {
  const idempotencyKey = buildIctQuantIdempotencyKey(ictSignal);
  const reasons = [];
  const tfMs = TIMEFRAME_MS[String(ictSignal.timeframe).toUpperCase()];
  const closedAt = Date.parse(ictSignal.closed_candle_at);
  if (ictSignal.status !== "SIGNAL_READY") reasons.push("ICT_SIGNAL_NOT_READY");
  if (!["BULLISH", "BEARISH"].includes(ictSignal.bias)) reasons.push("ICT_DIRECTION_NEUTRAL");
  if (!Number.isFinite(closedAt) || now - closedAt < 0 || now - closedAt > tfMs * 2) reasons.push("ICT_CANDLE_STALE_OR_NOT_CLOSED");
  if (!quantResult || quantResult.status !== "analysis_complete") reasons.push("QUANT_ANALYSIS_INCOMPLETE");
  const signal = quantResult?.signal && typeof quantResult.signal === "object" ? quantResult.signal : {};
  const direction = signal.direction === "LONG" || signal.direction === "SHORT" ? signal.direction : "NEUTRAL";
  const expected = ictSignal.bias === "BULLISH" ? "LONG" : ictSignal.bias === "BEARISH" ? "SHORT" : "NEUTRAL";
  if (direction === "NEUTRAL") reasons.push("QUANT_DIRECTION_NOT_CONFIRMED");
  else if (direction !== expected) reasons.push("ICT_QUANT_DIRECTION_MISMATCH");
  if (signal.signal_state !== "SIGNAL_READY") reasons.push("QUANT_RISK_OR_QUALITY_GATES_REJECTED");
  const plan = signal.trade_plan ?? quantResult?.proposal ?? null;
  const planError = validatePlan(plan, expected);
  if (planError) reasons.push(planError);
  const safety = quantResult?.safety ?? {};
  if (safety.orders_created !== false || safety.live_trading !== false || safety.withdrawal !== false) reasons.push("QUANT_SAFETY_CONTRACT_INVALID");
  return {
    status: reasons.length ? "REJECTED" : "ACCEPTED",
    reason_codes: [...new Set(reasons)],
    idempotency_key: idempotencyKey,
    proposal: reasons.length ? null : {
      ...plan, symbol: ictSignal.symbol, timeframe: ictSignal.timeframe,
      direction: expected, ict_result_id: Number(ictSignal.id), ict_bias: ictSignal.bias,
      ict_confluence_score: Number(ictSignal.confluence_score),
      ict_setup_types: Array.isArray(ictSignal.setup_types) ? ictSignal.setup_types : [],
      ict_closed_candle_at: ictSignal.closed_candle_at, status: "PROPOSAL_ONLY",
    },
  };
}
