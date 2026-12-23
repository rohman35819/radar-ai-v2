# Pre-registration — H1b rolling category z-score + majority consensus — 23 December 2026

Status: **PRE-REGISTERED BEFORE EXECUTION**. Production threshold 0.65/0.60, active strategy, risk parameters, Kill Switch, Autonomy Stage, worker and safety flags unchanged. Rp0, no order.

## Motivation
H1 (PR #487) raised category agreement to 58.3% OOS but never reached |score| ≥ 0.65; H4 real book showed only 228/3,031 observations pass spread ≤10 bps & depth ≥$250k. H1b addresses scale comparability across categories without fitting on outcomes.

## Dataset and split (fixed, no outcome dependence)
- 36 symbols from `docs/quant/quant-calibration-v2-evidence-20261222.json` split: 12 train / 12 validation / 12 OOS, symbol-disjoint, drawn from 104 FULL_12 delisted + BTC/ETH/SOL by sha256(symbol + 'calib-v2-20261222').
- 4 time-disjoint 2025 monthly H1 windows: 2025-03, 2025-06, 2025-09, 2025-12, 24 closed bars each, warmup 140 closed bars strictly preceding the first evaluated bar, horizon 12.
- Costs: fee+slippage 0.06% round trip, funding 0.01%/8h.

## H1b formula (fixed before execution)
For each evaluation bar i, using ONLY closed bars ≤ i:
1. `categoryScores(i)` = the three engine category scores at bar i.
2. For each category c, compute rolling mean `mu_c(i)` and std `sd_c(i)` over the previous **140 closed bars** (`i-140 … i-1`), strictly excluding bar i and all future bars. `z_c(i) = (categoryScores_c(i) - mu_c(i)) / max(sd_c(i), 1e-6)`.
3. Majority direction: if ≥2 of 3 categories have `z_c > 0` → LONG; if ≥2 have `z_c < 0` → SHORT; else NEUTRAL (score 0).
4. `raw_z = mean(z_c for categories agreeing with majority)`; `h1b_score = tanh(raw_z / 2) * (0.5 + 0.5 * riskFilterStrength)`; sign assigned by majority direction.
5. Signal requires unchanged `|h1b_score| >= 0.65` AND `riskFilterStrength >= 0.60`. No parameter is tuned on validation or OOS.

## Leakage and symbol-selection control
- **Phase A (historical folds):** all 36 symbols evaluated with no liquidity-based selection, so there is **zero look-ahead in symbol selection** for historical folds. Rolling z-score uses only past 140 bars; folds are time-disjoint; horizon uses future closed bars only after signal.
- **Phase B (leakage-free real-liquidity forward check):** after Phase A is frozen, probe live `/fapi/v1/ticker/bookTicker` and `/fapi/v1/depth?limit=100` for the 36 symbols; keep ONLY symbols with real spread ≤10 bps AND real depth ≥$250,000 at probe time T0. Evaluate H1b on the latest 24 closed real klines with real risk/microstructure at T0; report eligible symbol count, samples, and passing signals. Historical archive does not contain depth/bookTicker, so historical folds never claim real-liquidity filtering.

## Metrics and success criteria
Per split/fold: valid samples, raw composite vs H1b score distribution (min/max/mean/p95 |score|), directional conflict share (positive/negative/flat formula counts and category sign split), signals passing 0.65 & 0.60, trades, net expectancy, profit factor, win rate, max drawdown, real liquidity eligibility and rejection counts. Success requires OOS expectancy > 0, PF > 1.2, DD < 10%, ≥2 folds with signals, and Phase B real-liquidity confirmation.

## Stopping and provenance
No parameter changes after execution. Results to `docs/quant/quant-h1b-evidence-20261223.json` and Supabase `nexus.quant_research_evaluations` with provenance `quant-h1b:%` and `ON CONFLICT DO NOTHING`. Abort on checksum failure, look-ahead detection, threshold/control change or order path.
