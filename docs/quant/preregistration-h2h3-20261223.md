# Pre-registration — H2 calibrated risk aggregation + H3 regime gate — 23 December 2026

Status: **PRE-REGISTERED BEFORE EXECUTION**. Production threshold confidence 0.65 / risk 0.60, active strategy, risk parameters, Kill Switch, Autonomy Stage, worker and safety flags unchanged. Rp0, no order.

## Universe and data (multi-year, verifiable)
- BTCUSDT, ETHUSDT, SOLUSDT only (the 3 symbols that pass real liquidity in H1b Phase B).
- Official Binance USD-M monthly 1h klines 2024-01 … 2026-11 (checksum-verified `.zip.CHECKSUM`), plus daily `bookDepth` / `bookTicker` archives for stratified point-in-time validation and live real proxy book for forward check.
- No synthetic candle or depth. Any missing month is recorded `DATA_UNAVAILABLE`, never imputed.

## Point-in-time liquidity/spread control (no future liquidity)
1. Every decision uses only closed bars ≤ decision bar i. Warmup 140 prior closed bars.
2. Historical spread proxy at bar i: `(high_i - low_i)/close_i * 10000` (upper bound, point-in-time); historical liquidity proxy: median `close*volume` over preceding 20 closed bars. Both computed strictly from data ≤ i.
3. Stratified audit: for one calendar day per month, fetch that day's official `bookDepth` archive and compare point-in-time notional/side depth with the proxy; report agreement and any disagreement. `bookTicker` archive covers 2024-02…2024-04 only; for other periods historical bid/ask spread is not available, so the kline spread upper bound is explicitly labelled a proxy, not a real quote.
4. Forward validation uses LIVE real `/fapi/v1/ticker/bookTicker` and `/fapi/v1/depth?limit=100` at probe time (no future liquidity).

## Temporal splits (no shuffle)
- Train: 2024-01-01 … 2024-12-31.
- Validation: 2025-01-01 … 2025-06-30.
- OOS: 2025-07-01 … 2026-06-30.
- Forward: latest 24 closed H1 bars + live real book at probe time (2026-12).
- Decision sampling: one 1h closed bar per calendar day (24:00 UTC boundary) to bound compute while covering every month; 12-bar forward horizon, fee 4 bps/side, slippage 1 bps/side, funding 0.01%/8h.

## Fixed candidate definitions (no fitting on validation/OOS)
- **Baseline:** `compositeAlphaScore * (0.5 + 0.5*riskFilterStrength)` with unchanged gates 0.65/0.60.
- **H2 (calibrated risk aggregation):** `risk_cal = 0.5 + 0.5 * percentile_rank(trailing_140_mean(margin_of_safety))`, where `margin_of_safety = max(0, mean(RISK_FILTER normalized) - 0.5) / 0.5` computed from past-only bars; direction score unchanged; gate `risk_cal >= 0.60`. This replaces a raw weighted mean with a rolling-calibrated distribution rank, same [0,1] scale.
- **H3 (regime gate, ≥140 warmup):** allow direction only when trailing-140 annualised volatility is within `[0.20, 1.00]` and trailing-140 close-regression z-score `|slope_z| >= 0.5`; otherwise direction = NEUTRAL (score 0). No parameters fitted on validation/OOS.
- **H2+H3:** both applied, gates 0.65/0.60 unchanged.

## Metrics and success criteria
Per arm/split/symbol/timeframe: decisions, signals, trades, net PnL, win rate, profit factor, max drawdown, liquidity/spread proxy rejection count, regime pass count, bookDepth audit agreement. Success requires OOS net PnL > 0, PF > 1.2, DD < 10%, ≥2 symbols and ≥2 regimes with signals, plus forward real-book confirmation. No promotion on train alone.

## Leakage, survivorship & stopping
- Leakage checks: past-only warmup/rank/regime, temporal splits, no future liquidity, no OOS-fitted parameter.
- Survivorship: BTC/ETH/SOL are survivors; explicitly flagged as residual bias (only symbols with real liquidity pass, per H1b).
- Stop after pre-registered splits + one forward probe; abort on checksum mismatch, look-ahead detection, threshold/control change or order path.
- Provenance: `docs/quant/quant-h2h3-evidence-20261223.json` and Supabase `nexus.quant_research_evaluations` with `quant-h2h3:%`, `ON CONFLICT DO NOTHING`.
