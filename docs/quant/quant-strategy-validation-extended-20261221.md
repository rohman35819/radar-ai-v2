# Extended Quant strategy validation — 21 December 2026

Continuation of the isolated research track (PR #475/#476). Production threshold 0.65/0.60, active strategy, worker and safety flags unchanged. No fabricated signal or forced ACCEPTED.

## 1. Supabase source of truth (12 evaluations)

Read-only audit run `50774208029` returned **12 rows / 12 unique provenance refs** from `nexus.quant_research_evaluations`, matching local evidence. All metrics are NULL because no method produced a cost-passing trade.

| Method | Train bars | Train signals | OOS bars | OOS signals | Trades | Net expectancy | Profit factor | Win rate | Max DD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| current | 3756 | 0 | 2196 | 0 | 0 | n/a | n/a | n/a | n/a |
| category_balanced | 3756 | 0 | 2196 | 0 | 0 | n/a | n/a | n/a | n/a |
| majority_consensus | 3756 | 0 | 2196 | 0 | 0 | n/a | n/a | n/a | n/a |
| median_direction | 3756 | 0 | 2196 | 0 | 0 | n/a | n/a | n/a | n/a |
| momentum_regime | 3756 | 5 | 2196 | 0 | 0 | n/a | n/a | n/a | n/a |
| risk_max | 3756 | 0 | 2196 | 0 | 0 | n/a | n/a | n/a | n/a |

Max |score|: current 0.391/0.383, category_balanced 0.404/0.387, majority 0.537/0.494, median 0.664/0.687, momentum_regime 0.749/0.735, risk_max 0.493/0.492 (train/OOS).

## 2. Bias and leakage audit

- **Temporal leakage:** none detected. Warmup uses 140 prior closed bars; signal at bar i is computed only from data up to i; returns are measured from i+1 to i+12. Train Jan–Feb 2025 and OOS Mar 2025 are contiguous and non-overlapping; no shuffle.
- **Parameter overfit:** methods are fixed heuristics, not fitted to OOS. Residual risk: the `momentum_regime` volatility band (0.001–0.03) and the use of OOS max scores for comparison are post-hoc observations; the method degraded from 5 train signals to 0 OOS signals, so it was **not promoted**.
- **Survivorship bias:** historical time-series backtest uses only BTC/ETH/SOL — surviving, high-liquidity assets. The 517-symbol scan is cross-sectional, not a time series. This limits generalization; full multi-asset historical data with delisted symbols remains a prerequisite for any production proposal.
- **Cost realism:** fee 4 bps/side, slippage 1 bps/side, funding 0.01%/8h, leverage 3, 1% equity risk, $1,000 notional cap, staged TP + ATR SL. No metric is reported where no trade occurred.

## 3. Extended paper-forward validation

Real public USD-M bars via allowlisted proxy: **10 symbols × 3 timeframes (M30/H1/H4) = 30 combinations**, last 24 closed bars each, 12-bar forward horizon, fees+slippage 0.06% round trip. Evidence `docs/quant/quant-forward-extended-20261221.json`.

Result: **0 qualifying signals across all 30 combinations and 4 candidate methods** (720 bar-method evaluations); therefore 0 forward trades, expectancy/PF/win-rate undefined. No data errors were recorded. This confirms the OOS conclusion on current live market conditions.

## 4. Comparison and recommendation

Current production method and every candidate produce zero executable signals in train, OOS and forward validation. `median_direction` and `momentum_regime` raise directional scores into the 0.65 band on some bars, but risk gating and cost checks still eliminate all trades. There is no evidence of superior net expectancy, profit factor, drawdown or stability.

**Recommendation to BOS: do not change the active strategy or thresholds.** Keep the research track open, pre-register the next hypothesis, and add delisted-aware multi-asset historical data before any change proposal. Paper Trading remains **BLOCKED** until a genuine signal passes unchanged gates and a production virtual-position E2E is proven.

## 5. Safety

Worker simulation active; Kill Switch false, paused false, Autonomy Stage 1, `execute_trade=false`, `withdraw=false`. No Binance/Testnet order, withdrawal, private-account access, paid service, or threshold/permission/credential change. Rp0.
