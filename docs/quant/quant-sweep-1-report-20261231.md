# SWEEP-1 — Failed-Breakout / Stop-Run Reversal: NO-GO (31 December 2026)

> Pre-registered before execution: `docs/quant/preregistration-sweep-1-20261231.md`
> (registration SHA256 `b1f53eff06081e92075f230bb13caba31633bcb26dc6c01f9f7b89c683ea1e1c`).
> Evidence: `docs/quant/quant-sweep-1-evidence-20261231.json`; script `scripts/quant-sweep-1-confirm.py`.
> Offline isolated research, Rp0. No production DB mutation, deploy, migration,
> order, testnet order, withdrawal, threshold/strategy/control/RLS/permission change.

## 1. Hypothesis & distinctness

15 prior tracks are NO-GO. SWEEP-1 is the first **failed-breakout / stop-run
reversal** candidate: penetration of the prior 20-bar low/high with same-bar
reclaim, 24h overreaction context opposing the reversal, and 3 past-only
ATR-normalized magnitudes (penetration, reclaim, body) combined by Fisher on
the **continuous** production [-1,1] scale. Distinct from SQUEEZE-1 (breakout
continuation), ICT heuristics (FVG/OB/CHOCH), microstructure book/flow and
cross-sectional rank. Gate 0,65/0,60 unchanged; no binary saturation.

## 2. Data & execution

- 105 official `data.binance.vision` USD-M monthly 1h klines (2024-01..2026-11,
  BTCUSDT/ETHUSDT/SOLUSDT), checksum-verified in local cache and reused;
  3.177 aligned daily decisions (train 1083 / val 543 / OOS 1095 / holdout 456),
  `alignment_fail=0`, `no_leak_fail=0`.
- Past-only 140-day rolling z-scores, `S_raw = d·tanh(√F/12)` on conjunction;
  independent train-fitted 3-feature adverse-tail risk; ATR14 TP2/SL1 payoff;
  costs 0,0006 + funding 0,0001/3×H (paper parity 0,0010 + 0,0004).

## 3. Results

| Split | n | Sweep events | Direction AUC | Risk AUC | Gate signals | Trades | Expectancy (cost1) |
|---|---:|---:|---:|---:|---:|---:|---:|
| train | 1083 | 89 | 0.504650 | 0.479721 | 2 | 2 | **−0.01386262** (t=−36.7411, win 0) |
| validation | 543 | 57 | 0.503095 | 0.536051 | 0 | 0 | undefined |
| OOS | 1095 | 85 | **0.501238** | **0.481271** | 1 | 1 | **−0.01184118** (−0.01224118 paper parity, PF 0.0, win 0) |
| holdout | 456 | 32 | 0.506385 | 0.477891 | 0 | 0 | undefined |

`max |S_raw| = 0.769827` shows the gate is reachable, but every gate-passing
candidate **loses** (0% win rate in train and OOS), directional AUC is at
random-noise level (~0.50) and risk OOS AUC 0.4813 < 0.55.

## 4. Decision

**NO-GO** under unchanged pre-registered criteria: OOS AUC ≈0.50, <10 gate
signals, negative expectancy at both cost levels, t-stat negative, risk OOS
AUC < 0.55, PF 0.0. No tuning, OOS peeking or threshold reduction.

## 5. Safety & next

Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, Kill Switch,
Autonomy Stage, RLS/permissions, `paper_trade=false`, `execute_trade=false`,
`withdraw=false` unchanged; 0 real `ACCEPTED` signals, 0 real paper plans/fills.
Paper Trading remains **BLOCKED**. Next requires a genuinely different
pre-registered mechanism or maintaining fail-closed proposal-only.
