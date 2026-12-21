# Quant strategy research — 21 December 2026

Isolated research track. Production threshold (composite 0.65, risk 0.60), active strategy, worker and all safety flags unchanged. No fabricated signal, no forced ACCEPTED, no order.

## Root cause (measured)

- 517-symbol real scan: 0 PASS, 491 REJECTED, 26 ERROR; `DIRECTION_NOT_CONFIRMED` 491/491 and `RISK_FILTER_REJECTED` 488/491; composite −0.389…+0.353, risk 0.402…0.700.
- Formula audit (200 registrations): 80 `simulation_greeks_risk/RISK_FILTER`, 38 `return_momentum_volatility/SIGNAL`, 35 `simulation_greeks_risk/SIGNAL`, 18 `mean_reversion_statarb/SIGNAL`, 6 `mean_reversion_statarb/RISK_FILTER`, plus SIZING/RET. Highest weights include `bid_ask_spread_filter` 1.5, `gbm_touch_probability` 1.4, `orderbook_liquidity` 1.4, `adx_dmi_risk_filter` 1.4 — several are risk/microstructure formulas registered with SIGNAL role, adding near-zero or opposing directional contributions.
- Primary cause is **strategy design**: a weighted mean over heterogeneous directional families cancels momentum against mean-reversion and stat-arb; empirical composite ceiling ~0.35–0.39. Secondary: risk strength is a weighted mean of [0,1] safety scores centred ~0.50, so 0.60 is an above-average condition. Not a data/parsing bug.

## Candidates and backtest

Dataset: official checksum-verified Binance USD-M 1h BTC/ETH/SOL, Jan–Feb 2025 train (3756 bars), Mar 2025 OOS (2196 bars). Costs: fee 4 bps/side, slippage 1 bps/side, funding 0.01%/8h, leverage 3, virtual risk 1% equity, notional cap $1000 of $10,000, staged TP30/30/40 + ATR SL, 12-bar horizon. Evidence: `docs/quant/quant-strategy-research-evidence.json`.

| Method | Train max abs score | Train signals | OOS max abs score | OOS signals | OOS trades | OOS expectancy |
|---|---:|---:|---:|---:|---:|---:|
| current | 0.391 | 0 | 0.383 | 0 | 0 | n/a |
| category_balanced | 0.404 | 0 | 0.387 | 0 | 0 | n/a |
| majority_consensus | 0.537 | 0 | 0.494 | 0 | 0 | n/a |
| median_direction | 0.664 | 0 | **0.687** | 0 | 0 | n/a |
| momentum_regime | **0.749** | 5 | **0.735** | 0 | 0 | n/a |
| risk_max | 0.493 | 0 | 0.492 | 0 | 0 | n/a |

`median_direction` and `momentum_regime` raise directional score into/above the 0.65 band, but **no candidate produces a risk-passing executable trade OOS**. `momentum_regime` produced 5 train signal bars but 0 closed trades after cost/risk/horizon checks. Profit factor, expectancy and drawdown are therefore undefined — there is no performance advantage to claim.

## Paper-forward validation

Latest real closed H1 bars for BTC/ETH/SOL/XRP/BNB through the allowlisted proxy (`docs/quant/quant-forward-validation-20261221.json`): risk 0.466–0.544, current composite −0.223…+0.075, best candidate `momentum_regime` −0.627…−0.201. **0 `SIGNAL_READY` across all 5 symbols × 4 methods.**

## Comparison and recommendation

| Dimension | Current | Best candidate | Verdict |
|---|---|---|---|
| Signal count OOS | 0 | 0 | no improvement |
| Net expectancy | undefined | undefined | not demonstrable |
| Profit factor / win rate / drawdown | undefined | undefined | not demonstrable |
| Stability across train/OOS | stable zero | regime method degrades 5→0 signals | weaker |

No candidate meets the bar for replacing the active strategy. Recommendation to BOS: **do not change the active strategy or thresholds yet**. Keep the research track open with a larger multi-asset, multi-regime dataset and a pre-registered alternative risk aggregation before any proposal. The only honest immediate action is to keep Paper Trading BLOCKED until a genuine signal passes the unchanged gates.

## Safety

Worker simulation remains active; Kill Switch false, paused false, Autonomy Stage 1, `execute_trade=false`, `withdraw=false`. No Binance/Testnet order, withdrawal, private-account access, threshold/permission/credential change or paid service. Rp0.
