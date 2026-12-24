# Pre-registration — Structural alpha aggregation + independent risk scoring — 24 December 2026

Status: **PRE-REGISTERED BEFORE EXECUTION**. Production threshold confidence ≥0,65 and risk ≥0,60, active strategy, risk parameters, Kill Switch, Autonomy Stage, worker and safety flags unchanged. Offline research only, Rp0, no order.

## Evidence basis (PR #494 audit + formula registry)
- 200 unique formula IDs (no duplicate IDs), but **35 `simulation_greeks_risk/SIGNAL` formulas** include risk/microstructure names in the alpha role (`bid_ask_spread_filter` w1.5, `orderbook_liquidity` w1.4, `gbm_touch_probability` w1.4) plus **86 `RISK_FILTER`** and **21 `SIZING`** formulas. These diluted/cancelled directional consensus: 65,8%–100% opposing-sign conflict, raw composite 4,81–8,50 σ below 0,65, negative calibration slopes.

## Fixed formula pruning (evidence-based, no OOS peeking)
Include ONLY formulas with `category in ('return_momentum_volatility','mean_reversion_statarb')` AND `role in ('SIGNAL','RET')` → **58 alpha formulas**. Exclude all `simulation_greeks_risk/SIGNAL` (35), all `RISK_FILTER` (86), all `SIZING` (21). Zero duplicate IDs to remove. Risk scoring never contributes to alpha direction or score.

## Three ablation stages (gates unchanged 0,65 / 0,60)
- **Stage 1 — Alpha aggregation only:** `A = tanh( Σ w_i·norm_i / Σ |w_i| )` over the 58 alpha formulas; direction `sign(A)`, confidence = `|A|`; risk = unchanged engine `riskFilterStrength`.
- **Stage 2 — Alpha + probability calibration:** fit 1D logistic `P(hit12)=sigmoid(a+b·|A|)` on **train symbols × train months** with `hit12 = sign(A)·(close_{i+12}/close_{i+1}-1) > 0`; choose logistic vs constant 0,5 on **validation** by Brier score; **freeze parameters before OOS**; confidence = frozen calibrated probability.
- **Stage 3 — Alpha + calibration + independent risk:** Stage 2 plus an independent risk score in [0,1] from four point-in-time real factors (equal mean, no alpha formula):
  1. `vol_safety = clamp(1 - (annualised_vol_140 - 0.2)/0.8, 0, 1)`
  2. `spread_safety = clamp(1 - spread_proxy_bps/10, 0, 1)`
  3. `liquidity_safety = clamp(log10(liquidity_proxy_usd / 250000)/2, 0, 1)`
  4. `dd_safety = clamp(1 - trailing_140_max_drawdown/0.15, 0, 1)`
  `risk_independent = mean(1..4)`; gate ≥0,60. `spread_proxy_bps=(high-low)/close*10000` and `liquidity_proxy_usd=median(close*volume, 20 prior bars)` are strictly point-in-time (≤ decision bar), audited against stratified official `bookDepth` archive.

## Dataset, splits and costs
- BTCUSDT, ETHUSDT, SOLUSDT; official checksum-verified USD-M monthly 1h klines 2024-01…2026-11 (105 files), one 1h closed decision per calendar day, warmup 140 closed bars, horizon 12.
- Train 2024, validation 2025 H1, **OOS 2025 H2–2026 H1 (time-disjoint)**, holdout 2026 H2; forward validation on latest 24 closed bars + live real `/ticker/bookTicker` & `/depth?limit=100`.
- Costs: fee 4 bps/side, slippage 1 bps/side, funding 0,01%/8h (≈0,0000333/bar), no synthetic signal.

## Metrics and success criteria
Per stage/split/symbol/regime: signals, trades, net PnL, win rate, profit factor, max drawdown, Brier/ECE (Stage 2+), calibration slope, risk-factor distribution, rejection reason counts. Success requires OOS net PnL > 0, PF > 1,2, DD < 10%, ≥2 symbols and ≥2 regimes with signals, plus forward real-book confirmation. No promotion on train/validation alone; OOS never used to choose formulas or calibration.

## Leakage / stopping / provenance
Leakage controls: past-only warmup/vol/DD/spread/liquidity/pruning, frozen calibration before OOS, temporal splits, bookDepth audit no future liquidity. Abort on checksum mismatch, OOS peeking, threshold/control/permission change or order path. Results to `docs/quant/quant-structural-alpha-evidence-20261224.json` and Supabase `nexus.quant_research_evaluations` with `quant-struct:%`, `ON CONFLICT DO NOTHING`.
