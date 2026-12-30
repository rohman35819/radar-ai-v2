# SQUEEZE-1 — Volatility-Compression Breakout: NO-GO (31 December 2026)

> Pre-registered before execution: `docs/quant/preregistration-squeeze-1-20261231.md`
> (registration SHA256 `2cad61d61f97d2332c74da780facb8b4bf1fe44e6dd2449691a5d8cf3f2ed107`).
> Evidence: `docs/quant/quant-squeeze-1-evidence-20261231.json`; script `scripts/quant-squeeze-1-confirm.py`.
> Offline isolated research, Rp0. No production DB mutation, deploy, migration,
> order, testnet order, withdrawal, threshold/strategy/control/RLS/permission change.

## 1. Hypothesis & distinctness

13 prior tracks are NO-GO. SQUEEZE-1 is the first **pure price-structure
volatility-compression → directional breakout** candidate: ATR14/ATR140 squeeze,
latest closed H1 directional move in ATR14 units, and H4 6-bar closed slope
confirmation combined by Fisher statistic on the **continuous** production
[-1,1] scale (k=12). It uses no taker-flow, basis, funding/OI, order-book,
cross-sectional rank or legacy 58-formula registry, and does not saturate the
0,65 gate with a binary score.

## 2. Data & execution

- 105 official `data.binance.vision` USD-M monthly 1h klines (2024-01..2026-11,
  BTCUSDT/ETHUSDT/SOLUSDT), **105/105 `.CHECKSUM` verified**; 3.177 aligned
  daily decisions (train 1083 / validation 543 / OOS 1095 / holdout 456),
  `alignment_fail=0`, `no_leak_fail=0`.
- Past-only 140-day rolling z-scores on three channels; `S_raw = d·tanh(√F/12)`
  on conjunction only; independent train-fitted 3-feature adverse-tail risk;
  ATR14 TP2/SL1 pessimistic SL-first payoff; costs 0,0006 + funding
  0,0001/3×H (paper parity 0,0010 + 0,0004).

## 3. Results

| Split | n | Direction AUC | Risk AUC | Gate signals | Trades |
|---|---:|---:|---:|---:|---:|
| train | 1083 | 0.503466 | 0.482486 | 0 | 0 |
| validation | 543 | 0.500095 | 0.532050 | 0 | 0 |
| OOS | 1095 | **0.498818** | **0.483916** | 0 | 0 |
| holdout | 456 | 0.487828 | 0.483827 | 0 | 0 |

`max |S_raw| = 0.515345` across all 3.177 decisions — the unchanged 0,65 gate
is never reached; 0 gate signals, 0 trades, expectancy/PF/t-stat undefined.
Direction and risk AUCs remain at random-noise level in every split.

## 4. Decision

**NO-GO** under unchanged pre-registered criteria. No tuning, OOS peeking or
threshold reduction. Consistent with §§310–318: absence of intrinsic predictive
edge in free public market-data mechanisms under production gates, not a
parsing or implementation defect.

## 5. Safety & next

Production `signalThreshold=0.65`, `riskFilterStrength≥0.60`, Kill Switch,
Autonomy Stage, RLS/permissions, `paper_trade=false`, `execute_trade=false`,
`withdraw=false` unchanged; 0 real `ACCEPTED` signals, 0 real paper plans/fills.
Paper Trading remains **BLOCKED**. Next requires a genuinely different
pre-registered mechanism or maintaining fail-closed proposal-only.
