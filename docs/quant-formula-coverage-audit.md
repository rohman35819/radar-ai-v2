# Quant Formula Coverage Audit — BOS/Grok Formula Set

**Audit date:** 5 December 2026 (Asia/Jakarta)  
**Target branch:** `develop`  
**Scope:** Compare the formula families supplied by BOS with code that is actually present in the repository. This document is an implementation/readiness audit, not a claim that every listed formula is active.

## Status vocabulary

- **TS_ENGINE_ACTIVE** — has a registered evaluator in `src/quant/quantEngine.ts` on this branch and is evaluated by the live in-page Quant engine.
- **RESEARCH_OR_CALCULATOR** — a deterministic research/calculator implementation exists elsewhere in the repository, but it is not thereby an active signal in the TS engine.
- **PARTIAL_OR_PROXY** — related diagnostics exist, but the requested full statistical method/model is not implemented (for example, a simplified statistic without valid p-values).
- **BLOCKED_INPUT** — the current market input contract does not contain the required data.
- **NOT_VERIFIED** — no complete implementation was established by this audit; do not count it as active.

## Verified TypeScript engine inventory

The current branch after Batch48 registers **200 evaluators**: 20 pre-existing core evaluators plus 180 batch evaluators across Batches 1–48. The registry is a dynamic Map, has unique-ID validation, and no fixed formula-count cap. Exact catalogue coverage is **176/228**; **52 rows remain**. Four research helpers remain outside the catalogue. The NEXUS Edge runtime mirror now registers Batch42–44 as well; a dedicated parity test guards this path.

### 20 pre-existing core evaluators

| Formula ID | Existing evaluator | Notes |
|---|---|---|
| `log_return` | Log Return | Return feature |
| `return_zscore` | Return Z-Score | Rolling return statistic |
| `sample_stddev` | Sample Standard Deviation | Return dispersion |
| `realised_volatility` | Annualised Realised Volatility | Close-to-close return volatility |
| `rolling_momentum` | Rolling Momentum | Single-asset return momentum |
| `sharpe_ratio` | Rolling Sharpe Ratio | Simplified rolling ratio |
| `mean_reversion_zscore` | Mean-Reversion Z-Score vs SMA | Not a full pair residual model |
| `ornstein_uhlenbeck_kappa` | OU kappa proxy | Derived from existing series; distinct from full calibrated SDE fitting |
| `pearson_correlation` | Pearson vs benchmark | Benchmark aligned |
| `hedge_ratio_beta` | OLS hedge beta | Benchmark regression |
| `pair_spread` | Pair spread | Benchmark-based |
| `spread_zscore` | Spread Z-Score | Benchmark-based |
| `spread_half_life` | Spread half-life | AR(1)-style estimate |
| `adf_tstat` | Simplified ADF t-statistic | Not a full ADF test with p-values/critical values |
| `gbm_touch_probability` | Monte Carlo GBM TP/SL touch probability | Heuristic model; not validated edge |
| `pca_market_factor` | Power-iteration PCA factor | Limited engine feature set |
| `black_scholes_greeks` | Synthetic Black–Scholes delta | Synthetic inputs; not a live option chain |
| `bid_ask_spread_filter` | Bid/ask spread filter | Snapshot ticker input |
| `orderbook_liquidity` | Order-book liquidity | Snapshot depth input |
| `fractional_kelly` | Fractional Kelly proxy | Must not size real capital without validated OOS edge |

### 33 Batch 1 technical evaluators

SMA, EMA, WMA, DEMA, TEMA, HMA, KAMA, VWMA, MACD, PPO, ADX/DMI, Aroon, Parabolic SAR, Supertrend, Ichimoku Cloud, Donchian Channel Breakout, Keltner Channel Breakout, RSI (Wilder), Stochastic, Stochastic RSI, CCI, Williams %R, ROC, TRIX, Awesome Oscillator, Vortex, Coppock Curve, KST, Linear Regression Slope, Kalman Filter Trend, TSMOM, Cross-Sectional Momentum, and Heikin-Ashi Trend.


### 15 Batch 2 OHLCV/RET evaluators

| Formula ID | Formula | Role |
|---|---|---|
| `rolling_zscore_reversion_signal` | Rolling Z-Score Reversion | SIGNAL |
| `bollinger_bands_signal` | Bollinger Bands | SIGNAL |
| `bollinger_percent_b_signal` | Bollinger %B | SIGNAL |
| `connors_rsi_signal` | Connors RSI | SIGNAL |
| `percentile_rank_reversion_signal` | Percentile Rank Reversion | SIGNAL |
| `parkinson_volatility_risk_filter` | Parkinson Volatility | RISK_FILTER |
| `garman_klass_volatility_risk_filter` | Garman–Klass Volatility | RISK_FILTER |
| `rogers_satchell_volatility_risk_filter` | Rogers–Satchell Volatility | RISK_FILTER |
| `yang_zhang_volatility_risk_filter` | Yang–Zhang Volatility | RISK_FILTER |
| `ewma_volatility_risk_filter` | EWMA Volatility (RiskMetrics) | RISK_FILTER |
| `historical_vol_percentile_risk_filter` | Historical Volatility Percentile Rank | RISK_FILTER |
| `vol_regime_ratio_risk_filter` | Volatility Regime Ratio (Short/Long) | RISK_FILTER |
| `bollinger_bandwidth_risk_filter` | Bollinger Bandwidth | RISK_FILTER |
| `atr_natr_risk_filter` | ATR / Normalized ATR (NATR) | RISK_FILTER |
| `chaikin_volatility_risk_filter` | Chaikin Volatility | RISK_FILTER |

Batch 2 uses only the current OHLCV/return series and does not introduce new data-source dependencies. Volatility risk scores are dimensionless gates based on explicit transforms; they are not calibrated risk limits and require walk-forward/OOS calibration before strategy promotion.


### 3 Batch 3 RET statistical risk filters

| Formula ID | Formula | Role | Limitation |
|---|---|---|---|
| `hurst_rs_risk_filter` | Hurst Exponent (R/S) | RISK_FILTER | R/S slope proxy over fixed block sizes; regime diagnostic, not a forecast |
| `lo_mackinlay_variance_ratio_risk_filter` | Lo-MacKinlay Variance Ratio | RISK_FILTER | Descriptive q=5 variance ratio score; no robust Z statistic or p-value |
| `vol_of_vol_risk_filter` | Vol-of-Vol | RISK_FILTER | Dispersion of rolling 20-return volatility; requires calibration |

Batch 3 increased exact coverage from 48 to 51; Batch 4 increased it to 54; Batch 5 increased it to 55/228; Batch 6 increased it to 57/228; Batch 7 now increases it to 59/228 and leaves 169 entries pending. The 20 core evaluators remain excluded from this exact catalogue count unless an item-by-item mapping is verified. Batch 3 tests cover registration, role separation, finite bounded values, insufficient samples, flat/malformed returns. These outputs remain research diagnostics and are not calibrated trading risk limits.

## Other verified repository implementations

These are useful existing components and should be reused rather than duplicated. They are not automatically counted as active TS-engine signals.

| User formula family | Existing code | Current status / limitation |
|---|---|---|
| Rolling Z-Score, momentum, realised volatility, OLS spread | `research/python/quant_factors.py` | RESEARCH_OR_CALCULATOR |
| Pearson, OLS, OU estimate/half-life, Hawkes likelihood/branching ratio, fractional Kelly, Black–Scholes price, IV solver, Greeks, risk-neutral density | `research/python/quant_advanced.py` | RESEARCH_OR_CALCULATOR; Hawkes parameter fitting is not supplied |
| Pair alignment, Pearson on returns, ADF, Engle–Granger/MacKinnon, OLS hedge ratio, residual spread, spread Z-Score, AR(1) half-life | `research/python/pair_trading.py` | RESEARCH_OR_CALCULATOR; formation-window and OOS limitations are documented |
| PCA on cross-asset returns | `research/python/pca_factors.py` | RESEARCH_OR_CALCULATOR |
| Close-to-close realised volatility, downside volatility, ATR%, Parkinson, Garman–Klass, volatility percentile/regime | `research/python/volatility_regime.py` | RESEARCH_OR_CALCULATOR; not all estimators from BOS's list are present |
| Z-Score, PCA, correlation, volatility, momentum, pairs, OU, Hawkes, Kelly, options, risk-neutral density | `lib/quant-models.js` | RESEARCH_OR_CALCULATOR endpoint; separate from the TS signal registry |
| Black–Scholes–Merton price/Greeks (Delta, Gamma, Vega, Theta, Rho) | `lib/options-greeks.js` | RESEARCH_OR_CALCULATOR; theoretical European-option model only |

## Input readiness boundary — reconciled with Batch 15–24 contracts

The current TS market context now contains:
- OHLCV candles, benchmark candles and peer candles aligned by candle open time.
- Current book ticker and current order-book depth snapshot.
- Optional sampled timestamped order-book history (`orderBookHistory`), currently memory-only and low-frequency.
- Optional recent Binance aggregate trades (`trades`), with aggressor-side flag and bounded in-memory retention.
- Optional public USD-M derivatives history (`derivatives`): funding rates, sampled open interest and global long/short account ratios; bounded and memory-only.
- Optional strategy-level equity curve (`equityCurve`) and closed simulated-paper outcomes (`paperTradeHistory`). These are not inferred from asset prices and are not populated from live exchange fills.

The contract still does **not** contain:
- Options chain/quote surfaces, implied-volatility term structures, or timestamped option Greeks.
- Quote snapshots synchronized to each trade for effective/realized spread and Lee–Ready classification.
- Liquidation/force-order event history and account margin/position state for liquidation clusters or liquidation distance.
- Timestamp-aligned spot/perpetual basis history.
- Durable full-session trade/depth history, or a multi-strategy return panel for CSCV / backtest-overfitting probability.
- A user-defined TWAP execution schedule, anchored-VWAP start timestamp, or portfolio-level target/constraint/view contract for Black–Litterman.

Therefore, only formulas whose exact inputs are present may be promoted to `TS_ENGINE_ACTIVE`. Formulas requiring the missing contracts above remain `BLOCKED_INPUT` or research-only; no OHLCV proxy may silently replace them. A sampled current order book is not a high-frequency historical quote feed, and paper-trade history is not live execution history.

## Important implementation gaps to resolve before promotion

1. The TS `FormulaRole` supports `SIGNAL`, `RISK_FILTER`, `RET`, and `SIZING`. SIZING has a separate non-directional aggregation path; keep it separate from `compositeAlphaScore` and never interpret an aggregate sizing average as a portfolio allocation.
2. Do not feed raw beta, volatility, option Greeks, test statistics, or position sizes directly into directional alpha. Each model needs a documented output transform and a role-specific aggregator.
3. Statistical tests must expose statistic, p-value/critical values, sample size, specification, and limitations; a t-statistic-only proxy must not be labelled a full ADF/KPSS/PP/cointegration test.
4. Every formula needs a canonical ID, source-data contract, minimum samples/warm-up, finite-output tests, edge-case tests, and causal/lagging policy.
5. The registry-capacity regression test uses synthetic plugin definitions solely to verify registry capacity; it is not 500 market formulas and does not satisfy BOS's catalogue.

## Release boundary

This audit and the associated formula work are research/paper-only. No live orders, exchange private credentials, withdrawals, worker/scheduler activation, production deployment, or permission changes are included. Live trading and withdrawals remain OFF.

## Next work sequence

1. Port/reconcile existing research and calculator implementations into one formula manifest with explicit statuses and no duplicate IDs.
2. Implement the missing OHLCV/RET formulas in small tested batches.
3. Add data contracts and adapters for TRADES, OPT, DERIV, historical OB, and EQ only when the source and data quality can be verified.
4. Add a distinct SIZING path and tests; keep sizing outputs separate from alpha.
5. Run exact-head CI/security on the final PR head; only then consider merge and separately verify Hostless Build/LIVE.


## Exact-head validation evidence — 2 December 2026

Commit `58b6f6018ef8e0bc94e54344d4bcef821de07ae9` (the audit documentation update on this branch) has these completed GitHub Actions checks:

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2258 | PASS |
| RADAR AI security scans (Gitleaks + Trivy) | #977 | PASS |
| Quant Scientific CI | #56 | PASS |

These are GitHub Actions results for the cited commit. They validate the repository test/security/scientific-research workflows; they do **not** mean the entire BOS formula catalogue has been implemented, nor do they verify Hostless Build/LIVE.

## Batch 2 source change — 2 December 2026

- Added 15 real OHLCV/RET evaluators to `src/quant/quantEngine.ts`; default registry count is now 71 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3).
- Added isolated registration, role, finite-output, bounded-output and malformed/flat-input tests in `test/quant-formula-batch1.test.js`; expanded capacity regression to 518 (71 real registered formulas + 447 synthetic capacity-only plugins).
- Source commit: `a27e8361446c223c7adf6143c58a76ee5e948fc1`. Exact-head CI status must be read from GitHub Actions; earlier passing checks do not validate this source commit.

## Batch 2 validation — exact PR head — 2 December 2026

Latest validated commit: `6406786011bb3bfa07aafd03863e29139c6b2975`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2280 | PASS — includes npm test, strict TypeScript typecheck, Python tests and disposable PostgreSQL smoke tests |
| RADAR AI security scans | #987 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #66 | PASS — complete offline Python research suite |

An earlier run failed because two existing tests still expected the pre-Batch-2 total of 53. Those stale expectations were updated to 68 and the public-data report/script were reconciled. The later exact-head run above passed. This validates the source/tests on that commit, not a Hostless deployment.

**Release note:** `public/quant-live.js` has not yet been regenerated from `src/quant/browser-entry.ts`. Therefore Batch 2 is implemented and tested in the source branch but is not yet included in the browser bundle or deployed Quant page. Regenerate the bundle with the documented esbuild command before merge/release.


## Batch 3 source change — 2 December 2026

- Added three distinct RET-only statistical diagnostics to the TS engine: Hurst R/S, a descriptive Lo-MacKinlay variance-ratio score, and Vol-of-Vol.
- All three are RISK_FILTER outputs. The Lo-MacKinlay implementation deliberately does not claim a robust test statistic or p-value; no placeholder p-values are fabricated.
- Default engine count is now 71 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3). Exact catalogue coverage is 51/228, with 177 distinct catalogue rows pending; legacy core items remain excluded pending exact mapping.
- Test capacity expectation is 526 (79 real + 447 synthetic capacity-only plugins).
- Browser bundle regeneration, PR merge, Hostless Build and LIVE verification remain outstanding.


## Batch 3 exact-head validation — 2 December 2026

Validated commit: `4278ebc8dca3baa58e5ac52112b61de54f8b6969`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2307 | PASS — `npm test`, strict TypeScript, Python offline tests, disposable PostgreSQL smoke tests |
| RADAR AI security scans | #1000 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #79 | PASS — complete offline Python research suite |

The initial Batch 3 CI attempt exposed three stale 68-formula assertions in the public-data and realtime-canvas tests. Those expectations and the generated public-report registry counts were reconciled to 71; the exact-head run above then passed. This validates source/tests on the cited commit, not browser bundle regeneration, Hostless Build or LIVE deployment.


## Batch 4 source change — 2 December 2026

- Added `dfa_exponent_risk_filter` (Detrended Fluctuation Analysis), `volatility_cone_risk_filter` (empirical multi-horizon volatility percentile), and `rolling_correlation_risk_filter` (60-observation aligned asset/benchmark correlation transformed to a diversification score).
- All three are RISK_FILTER outputs, bounded to [0,1]. Rolling correlation is a diversification diagnostic, not a hedge ratio; the volatility cone is an empirical percentile transform, not a calibrated VaR limit.
- Default registry is 74 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3 + 3 Batch 4). Exact catalogue coverage is 54/228; 174 remain pending.
- Tests include registration/role, finite/bounded values, insufficient data, malformed inputs, public BTC/ETH M5 fixture coverage, and registry capacity 521 (74 real + 447 synthetic capacity-only entries).
- Browser bundle regeneration, PR merge, Hostless Build and LIVE verification remain outstanding.

## Batch 4 exact-head validation — 2 December 2026

Validated source/test commit: `c47a5a7fd61d3f533e36d780d9d16bdaedfcd1bf`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2324 | PASS — `npm test`, strict TypeScript, Python offline tests, disposable PostgreSQL smoke tests |
| RADAR AI security scans | #1007 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #86 | PASS — complete offline Python research suite |

This validates source/tests on the cited commit. It does not verify the browser bundle, Hostless Build or LIVE deployment.


## Batch 5 source change — 2 December 2026

- Added `garch_11_qmle_risk_filter` (GARCH(1,1)) using a deterministic constrained profile Gaussian QMLE grid over alpha/beta; omega is derived from sample unconditional variance and the final conditional variance is annualised by timeframe.
- Output is a bounded [0,1] RISK_FILTER. This is a coarse-grid estimator, not a full continuous optimizer; no claim of fitted production-grade GARCH parameters or calibrated risk limits is made. Walk-forward/OOS calibration remains required.
- Default registry is 79 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3 + 3 Batch 4 + 1 Batch 5 + 2 Batch 6 + 2 Batch 7). Exact catalogue coverage is 59/228; 169 remain pending.
- Tests cover deterministic registration, finite/bounded output, insufficient/flat data, public BTC/ETH M5 fixture activation, realtime canvas registry and capacity 522 (75 real + 447 synthetic capacity-only entries).

## Batch 5 exact-head validation — 2 December 2026

Validated source/test commit: `eae7f78fe38dfbbb88c70cd22ff81cc6dbd8207f`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2339 | PASS — `npm test`, strict TypeScript, Python offline tests, disposable PostgreSQL smoke tests |
| RADAR AI security scans | #1013 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #92 | PASS — complete offline Python research suite |

This validates source/tests on the cited commit. Browser bundle regeneration, Hostless Build and LIVE deployment remain separate and unverified.


## Batch 6 source change — 2 December 2026

- Added `egarch_11_risk_filter` (EGARCH(1,1)) with deterministic profile-QMLE grid over alpha/beta/gamma using Gaussian innovations and log-variance recursion.
- Added `gjr_garch_11_risk_filter` (GJR-GARCH(1,1)) with deterministic profile-QMLE grid over alpha/beta/asymmetry gamma and a stationarity constraint.
- Both are bounded [0,1] RISK_FILTER estimators with minimum-sample, finite-value and flat-variance guards. They are coarse deterministic grids, not full continuous optimizers or calibrated risk limits; walk-forward/OOS validation remains required.
- Default registry is 77 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3 + 3 Batch 4 + 1 Batch 5 + 2 Batch 6). Exact catalogue coverage is 57/228; 171 remain pending.
- Tests cover registration, role, finite/bounded outputs, insufficient/flat data, public BTC/ETH M5 fixture activation, realtime canvas and registry capacity 524 (77 actual + 447 synthetic capacity-only entries).

## Batch 6 exact-head validation — 2 December 2026

Validated source/test commit: `ef5ebfef772680f0342f8791e187d97a77761211`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2354 | PASS — `npm test`, strict TypeScript, Python offline tests, disposable PostgreSQL smoke tests |
| RADAR AI security scans | #1019 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #98 | PASS — complete offline Python research suite |

This validates source/tests on the cited commit. Browser bundle regeneration, Hostless Build and LIVE deployment remain separate and unverified.


## Batch 7 source change — 2 December 2026

- Added `spearman_rank_correlation_risk_filter` using average ranks (including ties) followed by Pearson correlation of ranks.
- Added `kendall_tau_correlation_risk_filter` using Kendall Tau-b with separate x/y tie-pair counts and a guarded denominator.
- Both consume 60 aligned asset/benchmark return observations and map absolute dependence to a bounded diversification score [0,1]. They are not hedge ratios or causal estimates.
- Default registry is 79 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3 + 3 Batch 4 + 1 Batch 5 + 2 Batch 6 + 2 Batch 7). Exact catalogue coverage is 59/228; 169 remain pending.
- Tests cover rank/tie handling, malformed/short samples, public BTC/ETH M5 fixture activation, realtime canvas and registry capacity 526 (79 actual + 447 synthetic capacity-only entries).

## Batch 7 exact-head validation — 2 December 2026

Validated source/test commit: `6806a7d996e252e516524b47c93880b12b78d07b`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2366 | PASS — `npm test`, strict TypeScript, Python offline tests, disposable PostgreSQL smoke tests |
| RADAR AI security scans | #1022 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #101 | PASS — complete offline Python research suite |

This validates source/tests on the cited commit. Browser bundle regeneration, Hostless Build and LIVE deployment remain separate and unverified.


## Batch 8 — OHLCV volume and liquidity evaluators — 2 December 2026

- Added 13 distinct catalogue evaluators: Close-to-Close Historical Volatility, NATR, OBV, Accumulation/Distribution Line, Chaikin Money Flow, Chaikin Oscillator, Money Flow Index, Force Index, Ease of Movement, Volume Oscillator, Amihud Illiquidity, Roll Spread Estimator, and Corwin–Schultz Spread.
- Exact IDs: `close_to_close_historical_volatility_risk_filter`, `natr_volatility_risk_filter`, `obv_signal`, `accumulation_distribution_line_signal`, `chaikin_money_flow_signal`, `chaikin_oscillator_signal`, `money_flow_index_signal`, `force_index_signal`, `ease_of_movement_signal`, `volume_oscillator_signal`, `amihud_illiquidity_risk_filter`, `roll_spread_estimator_risk_filter`, `corwin_schultz_spread_risk_filter`.
- Batch 8 uses validated OHLCV only. It does not claim trade-level VWAP, CVD, VPIN, order-flow imbalance or historical depth. Roll is null when first-order covariance is non-negative, because the estimator is then unavailable rather than zero by assumption.
- Default engine registry is 92 (20 core + 33 Batch 1 + 15 Batch 2 + 3 Batch 3 + 3 Batch 4 + 1 Batch 5 + 2 Batch 6 + 2 Batch 7 + 13 Batch 8). Exact catalogue coverage is 72/228; 156 remain pending.
- Tests cover role/ID uniqueness, finite/bounded output, deterministic evaluation, insufficient/malformed/flat data, monotone reference values (OBV, A/D, CMF, MFI, Force Index, Volume Oscillator), checksum-verified public BTC/ETH M5 fixture activation, realtime canvas and capacity 539 (92 real + 447 synthetic capacity-only entries).
- Batch 8 source commit: `082a63fa6fe77db13dd0ca31ea690a854495391e`. Source/test/report commits and latest exact-head CI evidence will be recorded after completion.
- Batch 8 outputs are relative research diagnostics, not calibrated transaction-cost forecasts or live execution limits. Paper-only; live trading and withdrawals remain OFF.


## Batch 9 — return-distribution and tail-risk diagnostics — 2 December 2026

- Added 11 distinct evaluators: Parametric VaR, Historical Simulation VaR, Cornish–Fisher VaR, Monte Carlo VaR, CVaR/Expected Shortfall, EVT Peaks-over-Threshold (GPD), Tail Ratio, Ljung–Box, Jarque–Bera, Block Bootstrap and Filtered Historical Simulation.
- Exact IDs: `parametric_var_risk_filter`, `historical_var_risk_filter`, `cornish_fisher_var_risk_filter`, `monte_carlo_var_risk_filter`, `cvar_expected_shortfall_risk_filter`, `evt_pot_gpd_risk_filter`, `tail_ratio_risk_filter`, `ljung_box_risk_filter`, `jarque_bera_risk_filter`, `block_bootstrap_risk_filter`, `filtered_historical_simulation_risk_filter`.
- VaR/ES/EVT methods expose bounded relative safety scores against a heuristic 3-sigma budget, not monetary VaR amounts or calibrated portfolio limits. Ljung–Box/Jarque–Bera expose relative diagnostic scores against fixed chi-square critical references, not p-values. EVT-POT is a method-of-moments GPD approximation, not MLE. Walk-forward, threshold and model-risk calibration remain required.
- Monte Carlo VaR and Block Bootstrap are deterministic under the engine seed; bootstrap resamples contiguous 5-return blocks across 24-bar paths.
- Default registry is 103 (20 core + 83 catalogue evaluators). Exact catalogue coverage is 83/228; 145 remain pending.
- Tests cover role/ID uniqueness, deterministic repeated outputs, finite/bounded scores, insufficient/flat inputs, public BTC/ETH M5 fixture activation, realtime canvas and registry capacity 550 (103 actual + 447 synthetic capacity-only entries).
- Source commit: `861ab21e978f7a2945a5c9a80a67d2a2bd4d51bf`; test/report/canvas commits follow. Exact-head CI pending.
- No live trading or withdrawals. Browser bundle and Hostless deployment remain separate release gates.


## Batch 10 — dependence and stationarity diagnostics — 2 December 2026

- Added 5 evaluators: KPSS level-stationarity diagnostic, Distance Correlation, Histogram Mutual Information, one-lag Granger Causality diagnostic and Lead-Lag Cross-Correlation diagnostic.
- Exact IDs: `kpss_level_stationarity_risk_filter`, `distance_correlation_risk_filter`, `mutual_information_risk_filter`, `granger_causality_risk_filter`, `lead_lag_correlation_risk_filter`.
- KPSS uses Bartlett/Newey–West long-run variance and a 5% critical reference (0.463); output is a relative score, not a p-value. Granger uses a one-lag nested OLS F statistic and fixed 3.84 reference; it is not a p-value or causal proof. MI uses a 10-bin histogram and is sensitive to binning/sample size. Distance correlation uses at most 100 aligned returns; lead-lag scans -5…+5 lags.

## Batch 11 — downside and performance evaluators — 2 December 2026

- Added 6 evaluators: Downside Deviation, Sortino Ratio, Omega Ratio, Gain-to-Pain Ratio, Upside Potential Ratio and Chandelier Exit distance risk filter.
- Exact IDs: `downside_deviation_risk_filter`, `sortino_ratio_signal`, `omega_ratio_signal`, `gain_to_pain_ratio_signal`, `upside_potential_ratio_signal`, `chandelier_exit_risk_filter`.
- Downside metrics use target return 0. Chandelier Exit uses a 22-bar high/low and 3×ATR trailing level, output as a bounded distance-to-stop score, not an order price. These scores do not establish strategy edge or position size.
- Default registry after Batch 11 is 114 (20 core + 94 batch evaluators). Exact catalogue coverage is 91/228; 137 remain pending. Only Sortino, Omega and Chandelier Exit are exact catalogue rows; Downside Deviation, Gain-to-Pain and Upside Potential are extra research helpers.
- Tests cover registration/roles, deterministic repeats, bounded values, symmetric-return reference identities, public BTC/ETH M5 fixture activation, realtime canvas and capacity 561 (114 actual + 447 synthetic capacity-only entries).
- Batch 10 source commit: `a830a44bf9992c907b51b1e4d4aa2cf2f958b79e`; Batch 11 source commit: `51fcf2f28366742aa9592d727b087968e2687372`. Exact-head CI pending.


## Batch 12 — Augmented ADF and ARCH-LM — 2 December 2026

- Added `augmented_adf_stationarity_risk_filter`: constant + one lagged difference regression; obtains the lagged-level coefficient t-statistic via partial regression and maps it against an approximate large-sample 5% reference (-2.86). It does not emit MacKinnon p-values or deterministic-trend variants.
- Added `arch_lm_heteroskedasticity_risk_filter`: Engle ARCH-LM with five lagged squared-return regressors; maps n×R² against chi-square(5) 5% reference (11.07), not a p-value.
- Both are bounded RISK_FILTER outputs and fail closed on insufficient/flat samples. Lag choice and critical-reference approximation require sensitivity/OOS calibration.
- Default registry is 116 (20 core + 96 batch evaluators). Exact catalogue coverage is 93/228; 135 remain pending.
- Tests cover IDs/roles, deterministic repeated outputs, insufficient/flat samples, public BTC/ETH M5 fixture activation, realtime canvas and capacity 563 (116 actual + 447 synthetic capacity-only entries).
- Batch 12 source commit: `450d1933cc353feb7e5c8d90a363de6b1af40b21`; tests and public report commits follow. Exact-head CI pending.


## Batch 13 — timestamp-aligned pair cointegration — 2 December 2026

- Added `engle_granger_cointegration_risk_filter`, `cointegrated_pair_spread_zscore_signal`, and `ou_pair_half_life_risk_filter`.
- Asset/benchmark candles are joined by exact openTime; duplicate timestamps, missing matches and insufficient history fail closed. This avoids silent array-index alignment.
- Engle–Granger uses log-price OLS then a one-lag ADF residual t-statistic against an approximate two-series 5% reference (-3.34); no MacKinnon p-value is claimed. Pair spread signal requires that approximate residual-stationarity threshold. OU half-life uses AR(1) decay on residuals and is available only for 0<phi<1.
- These are research diagnostics, not proof of cointegration or a calibrated hedge ratio. Structural breaks, multiple testing, transaction costs and walk-forward validation remain required.
- Default registry is 119 (20 core + 99 batch evaluators). Exact catalogue coverage is 96/228; 132 remain pending.
- Tests cover timestamp alignment, synthetic stationary pair residuals, fail-closed unaligned candles, roles/IDs, public BTC/ETH fixture, realtime canvas and capacity 566 (119 actual + 447 synthetic capacity-only entries). Pair formula activation on public BTC/ETH is not assumed; each can return null when the statistical condition is not met.
- Source commit: `93c4fdbe7c3b2a4c5475eaffac424895615d320d`; tests/report commits follow. Exact-head CI pending.


## Batch 14 — adaptive pair models — 2 December 2026

- Added `kalman_pair_spread_signal`: initializes alpha/beta by OLS over 40 timestamp-aligned log-price observations, then applies a two-state linear Kalman update with small process noise and residual-derived observation variance. Emits a bounded mean-reversion SIGNAL, not an exposed hedge ratio.
- Added `rolling_ols_hedge_stability_risk_filter`: computes four sequential 60-observation OLS slopes and maps coefficient dispersion to a bounded stability score. It is not a position-sizing multiplier.
- Both require exact openTime alignment and sufficient pair history; no executable hedge or cointegration guarantee is claimed.
- Default registry is 121 (20 core + 101 batch evaluators). Exact catalogue coverage is 98/228; 130 remain pending.
- Tests cover timestamped synthetic pair residuals, unaligned fail-closed behavior, role/ID, public BTC/ETH fixture, realtime canvas and capacity 568 (121 actual + 447 synthetic capacity-only entries).
- Batch 14 source commit: `d8880ccbdfeca0eba69ded8eda7ba970fab5533e`; test/report commits follow. Exact-head CI pending.


## Batch 15 — order-book snapshot factors — 2 December 2026

- Added `order_book_imbalance_signal` (top-10 bid/ask notional), `microprice_deviation_signal` (best bid/ask and top-level quantities), `orderbook_spread_risk_filter` (spread bps relative to configured max spread), and `orderbook_depth_liquidity_risk_filter` (top-10 notional relative to configured minimum liquidity).
- These consume the current order-book/ticker snapshot only. They do not claim historical OFI, CVD, VPIN, effective spread, Lee-Ready classification or trade-level market impact. Those require timestamped trade/depth streams.
- Missing, crossed, zero-quantity or malformed books fail closed. Batch 15 roles: 2 SIGNAL + 2 RISK_FILTER.
- Default registry after Batch 15 is 125 (20 core +105 batch evaluators). Exact catalogue coverage is 115/228; 113 remain pending. Three Batch 11 helpers are additional research formulas and are excluded from the catalogue numerator.
- Tests cover roles/IDs, real snapshot depth, missing/malformed books, public BTC/ETH data (book-dependent results may be null because the fixture is OHLCV-only), realtime canvas and capacity 572 (125 actual + 447 synthetic capacity-only entries).
- Batch 15 source commit: `8d906a4b93a4601de164f0e4399eb385fa86bd11`; test/report commits follow. Exact-head CI pending.


## Coverage correction — Batch 11 data provenance — 2 December 2026

A source-to-catalogue reconciliation found that three Batch 11 evaluators are research helpers not present in the user's 228-row catalogue (Downside Deviation, Gain-to-Pain and Upside Potential Ratio). Sortino and Omega were previously using underlying market returns even though the catalogue requires strategy equity (EQ); this was corrected by adding optional `equityCurve` input with strict positive-equity and increasing-timestamp validation. With no EQ curve, Sortino/Omega return null. Chandelier Exit is the third exact Batch 11 catalogue row. Therefore the correct exact coverage is 102/228, not 105/228; 126 rows remain pending. Registry count remains 125 (20 core +105 batch evaluators).


## Batch 16 — explicit SIZING role and four position-size evaluators — 2 December 2026

- Added a distinct `SIZING` FormulaRole. It is normalized [0,1], aggregated into `QuantSnapshot.sizingScore`, and excluded from `compositeAlphaScore`, directional aggregation and risk gates.
- Added `continuous_kelly_thorp_sizing` (mean log return / variance, capped by `kellyCap` default 0.25), `fractional_kelly_equity_sizing` (half-Kelly, requires strategy-level `equityCurve`), `volatility_targeting_sizing` (target annual volatility default 20%), and `atr_position_sizing` (risk budget default 1% divided by ATR stop-distance fraction).
- All outputs are research position fractions only. They are not consumed by PaperExecutionEngine or any live order path; no order placement, account allocation or real capital risk is implied.
- Default registry is 144 (20 core +124 batch evaluators). Exact catalogue coverage is 120/228; 108 remain pending. Three Batch 11 research helpers are outside the catalogue and excluded from the exact numerator.
- Tests cover SIZING role separation from alpha/risk, EQ-only Fractional Kelly, bounded fractions, public OHLCV activation (EQ-required Kelly null), realtime registry and capacity 576 (129 actual +447 synthetic capacity-only entries).
- Batch 16 source commit: `b602c65d33e65c5b1bbcb53682c2d8e73ffa91cd`; test/report commits follow. Exact-head CI pending.


## Strategy equity-curve integration — 2 December 2026

- `PaperExecutionEngine` now records a bounded in-memory mark-to-market equity curve, including realised PnL, open-position unrealised PnL and entry-fee accrual. Equal timestamps are replaced (multi-symbol tick) and older timestamps are ignored; history is capped at 1,000 points.
- `QuantTradingView` passes this paper strategy curve to `FormulaInput.equityCurve` before each formula evaluation. Sortino, Omega and Fractional Kelly can therefore use actual simulated strategy equity rather than substituting the underlying asset OHLCV return series. They remain unavailable until sufficient history exists.
- The HUD displays `PAPER SIZING` separately. SIZING values remain informational and are not consumed by PaperExecutionEngine or any live order path. No live execution is enabled.
- Tests cover timestamp ordering, mark-to-market changes, no-equity fail-closed behavior, Sortino/Omega using the paper curve, and HUD wiring.


## Batch 17 — strategy-equity drawdown and performance metrics — 2 December 2026

- Added `maximum_drawdown_risk_filter`, `average_drawdown_risk_filter`, `calmar_ratio_risk_filter`, `ulcer_index_risk_filter`, and `equity_sharpe_ratio_risk_filter`.
- All five consume only the optional strategy-level `equityCurve`. Input must contain at least 31 points with positive equity and strictly increasing timestamps. No underlying OHLCV/asset-price proxy is accepted.
- Maximum Drawdown is peak-to-trough fractional drawdown. Average Drawdown is the mean of underwater observations only. Ulcer Index is RMS percentage drawdown. Calmar uses CAGR / maximum drawdown and remains unavailable before 30 calendar days. Strategy Sharpe uses equity log returns and observed average sample interval for annualisation.
- The metrics are bounded [0,1] RISK_FILTER diagnostics, not calibrated portfolio risk limits. The current public BTC/ETH OHLCV fixture has no strategy equity, so these 5 are correctly registered but inactive (null) on that fixture.
- Registry: 134 (20 core +114 batch evaluators). Exact catalogue coverage: 111/228; 117 remain pending. Three Batch 11 research helpers are excluded from the catalogue numerator. Capacity test: 581 (134 actual +447 synthetic capacity-only entries).
- Tests include known drawdown reference values (MDD 25%, average underwater drawdown 25%, Ulcer Index 25%), invalid EQ fail-closed behavior, public fixture null behavior, realtime registry and role isolation.
- Source commit: `33f0f9566b7fa2d34ca2fc067fb307b2ed1b8f00`; test updates: `d82771693e74c5cbc7adb1bd710f8491f47d5f6a`, `740e3fe56c8b0e4752554da22a2e0ddb51201e77`, `3ed0faaf89956d129943a178f65503ce3ad7f94e`. Exact-head CI pending; do not infer a pass from previous heads.
- Browser bundle rebuild, PR merge, Hostless Build and LIVE remain unverified. Live trading/withdrawals OFF.


## Batch 18 — multi-asset portfolio sizing — 2 December 2026

- Added `inverse_volatility_portfolio_sizing`, `risk_parity_portfolio_sizing`, `minimum_variance_portfolio_sizing`, and `markowitz_mean_variance_sizing`.
- The data adapter intersects current and peer candle series by exact openTime; duplicates, insufficient overlap, fewer than 61 common prices or more than 10 assets fail closed. Current asset remains index 0 in the returned weight vector.
- Inverse Volatility uses normalized reciprocal sample volatility. Risk Parity uses iterative equal-risk-contribution approximation on sample covariance. Minimum Variance and Markowitz use long-only simplex-projected gradient optimization; Markowitz risk aversion defaults to 3.
- These are bounded SIZING weights, not order instructions, not short-enabled, and not proof of global optimality. Covariance conditioning, fees and walk-forward validation remain required.
- Default registry is 138 (20 core +118 batch evaluators). Exact catalogue coverage is 115/228; 113 remain pending. Three Batch 11 research helpers are outside the catalogue.
- Tests cover registration/role, deterministic weights, exact timestamp alignment and contiguous-bar rejection, missing/shifted/gapped peers, current-symbol weight indexing, realtime registry and capacity 585 (138 actual +447 synthetic capacity-only entries).
- Batch 18 source commit: `1780e91afdc205ed41537d32860b32fee5261321`; target-index correction: `2bb371ad584af0de9dc7bcbac12218064cd1349b`; test/public/canvas/report commits follow. Exact-head CI pending.

## SIZING aggregate display clarification
- `QuantSnapshot.sizingScore` is a weighted model-average diagnostic across heterogeneous sizing formulas (Kelly fractions, portfolio weights, volatility targets), not a single valid capital allocation. The HUD label is `SIZING AVG`; inspect individual SIZING formula outputs. No sizing result is wired to order execution.


## Batch 19 — aggregate-trade order flow and volume profile — 2 December 2026

- Added `cumulative_volume_delta_signal`, `trade_count_imbalance_signal`, `vpin_risk_filter`, `kyle_lambda_risk_filter`, `aggtrade_vwap_deviation_signal`, and `rolling_volume_profile_poc_signal`.
- `BinanceFuturesFeeder` polls public USDM Futures `/fapi/v1/aggTrades` at 60-second cadence (1,000 trades per fetch), validates aggregate-trade ID/timestamp/price/quantity/buyer-maker flag, merges by ID and retains at most 2,000 records per symbol in memory.
- Binance `m=true` means buyer is maker, so seller is taker/aggressor. CVD, count imbalance and VPIN use that direction. VPIN uses 50 volume buckets. Kyle's Lambda is a normalized regression diagnostic from aggregate-trade price changes and signed quantities; it is an approximation, not full event-by-event microstructure. VWAP/POC are rolling recent-aggTrade statistics, not full-session historical values.
- Trade data is not persisted; absent/stale/malformed streams fail closed. These formulas are not active on OHLCV-only fixtures.
- Default registry is 144 (20 core +124 batch evaluators). Exact catalogue coverage is 121/228; 107 remain pending. Three Batch 11 research helpers remain outside the catalogue.
- Tests cover aggTrade parser/taker-side semantics, deduplication, public URL construction, CVD/VPIN/Kyle/VWAP/POC numerical outputs, missing/unsorted streams, public fixture null behavior, realtime canvas and capacity 591 (144 actual +447 synthetic capacity-only entries).
- Batch 19 source commit: `148175d48582955bee9dfa76c964f8fae08e5652`; feeder adapter commit `30f51a413b735008a9605f55b846fa1736a3cfc4`; import fix `3ad98484f69ff5d9d3e3e5283999f4694b523de0`; tests and report commits follow. Exact-head CI pending.


## Batch 19 — recent aggregate-trade microstructure — 2 December 2026

- Added `cumulative_volume_delta_signal`, `trade_count_imbalance_signal` (extra helper), `vpin_risk_filter`, `kyle_lambda_risk_filter`, `aggtrade_vwap_deviation_signal`, and `rolling_volume_profile_poc_signal`.
- The public Binance USD-M Futures feeder fetches `/fapi/v1/aggTrades` every 60 seconds, up to 1,000 records per fetch, validates and deduplicates IDs, and retains at most 2,000 trades per symbol in memory. Formula validation requires at least 50 ordered finite trades; latest trade must be no more than 180 seconds old and no more than 5 seconds in the future.
- Binance `isBuyerMaker=true` means the buyer is maker, so the aggressor is seller. CVD and trade-count imbalance use that side. VPIN uses 50 equal-volume buckets. Kyle's Lambda is a normalized regression of price changes on signed trade quantity; it is a relative impact diagnostic, not a calibrated execution-cost forecast.
- VWAP and volume profile are rolling recent-trade windows, not full-session historical series. Volume profile uses 50 price bins, POC, and expands a 70% value area to calculate VAH/VAL.
- Trade history is memory-only, not durable. Missing/stale feed returns null. The public OHLCV-only BTC/ETH fixture intentionally has no aggTrades; Batch 19 therefore reports 0/6 active there.
- Registry: 154 (20 core +134 batch evaluators). Exact catalogue coverage: 130/228; 98 pending. Four helpers are outside the supplied catalogue (three Batch 11 research helpers and Batch 19 AggTrade Count Imbalance). Capacity test: 601 (154 actual +447 synthetic capacity-only entries).
- Initial source commit: `148175d48582955bee9dfa76c964f8fae08e5652`; feeder integration: `30f51a413b735008a9605f55b846fa1736a3cfc4`; stale-feed/value-area guard: `6700f40c24c7f07596fbab61be7279471cb80b39`; tests: `1b2c6857e9d1b703cc0f48c5cbc70de1cf775e44`.
- Exact-head CI for the latest freshness/value-area changes must be checked independently. Browser bundle artifact is generated in CI; the generated bundle still needs to be committed and the LIVE release gates remain separate.


## Batch 20 — public derivatives sentiment — 2 December 2026

- Added `funding_rate_raw_signal`, `funding_rate_zscore_signal`, `open_interest_delta_signal`, `oi_volume_ratio_signal`, and `long_short_account_ratio_signal`.
- Public USD-M Futures endpoints are allowlisted: `/fapi/v1/fundingRate`, `/fapi/v1/openInterest`, and `/futures/data/globalLongShortAccountRatio`. No API key or private account credential is used.
- Funding history retains up to 100 points; open interest is sampled once per 60 seconds; global long/short account ratio uses 5-minute observations, up to 100. Derivatives snapshots older than five minutes fail closed. Data is in-memory only.
- Raw funding and funding z-score are contrarian signals; OI delta requires two samples and price-direction confirmation; OI/rolling-volume ratio uses the available base-volume window (not a fabricated 24-hour total); global account ratio is a contrarian crowding signal.
- All five are exact catalogue matches. Registry: 149 (20 core +129 batch evaluators). Exact catalogue coverage: 125/228; 103 remain pending. Four helpers remain outside the catalogue. Capacity test: 596 (149 actual +447 synthetic capacity-only entries).
- The public OHLCV-only fixture intentionally has no derivatives history, so Batch 20 is registered but 0/5 active there. The actual derivatives feeder is read-only; no private positions or order path is involved.
- Exact-head CI and browser bundle verification are tracked separately; do not infer deployment from a source/test pass.


## Batch 20 — derivatives funding, OI and long/short sentiment — 2 December 2026

- Added `funding_rate_raw_signal`, `funding_rate_zscore_signal`, `open_interest_delta_signal`, `oi_volume_ratio_signal`, and `long_short_account_ratio_signal`.
- Public read-only proxy allowlist adds `/fapi/v1/fundingRate`, `/fapi/v1/openInterest`, and `/futures/data/globalLongShortAccountRatio`; symbols, periods and limits are bounded, and no credentials are forwarded.
- Feeder polls funding history (up to 100 points), current open interest (sampled every 60s) and global long-short ratio (5m period, up to 100 points), deduplicating by timestamp and retaining series in memory. Derivatives snapshots older than five minutes fail closed.
- Funding raw/z-score and long-short ratio are contrarian signals. OI delta requires two samples and price-direction confirmation. OI/Volume uses the last 120 available candle-volume observations (a rolling ratio, not an asserted full 24h value).
- Derivative series are memory-only; longer history requires durable persistence/checkpointing. Cash-and-carry/perp-spot basis remain blocked until a timestamp-aligned spot feed is added; liquidation-cluster and margin-distance metrics need force-order/account data.
- Default registry is 149 (20 core +129 batch evaluators). Exact catalogue coverage is 125/228; 103 remain pending. Four research helpers are outside the catalogue (three Batch 11 + AggTrade Count Imbalance Batch 19).
- Tests cover endpoint allowlist and bounded params, no credential forwarding, parser validation, freshness gates, formulas with synthetic derivative history, public OHLCV-only null behavior and realtime registry capacity 596 (149 actual +447 synthetic capacity-only entries).
- Batch 20 source commit: `3fb52cb23921088bc2e066c258d0837730eb5284`; feeder integration `5313b45363503ac6407ebceccace711aee9bc549`; QuantTradingView wiring `af157d82760d1a9997fdb60e267ca383e1d385c8`; proxy allowlist `f639737cb38ca3fe86e1023931156a1bc1959803`; tests and public report follow. Exact-head CI pending.


## Batch 21 — sampled order-book history — 2 December 2026

- Added `order_flow_imbalance_signal` using best-bid/best-ask OFI updates across consecutive depth snapshots.
- Added `depth_to_slippage_curve_risk_filter`, walking current 10-level book for buy/sell notionals USD 1k / 5k / 10k; any unfillable side/size fails closed.
- Feeder stores at most 120 timestamped depth snapshots per symbol in memory, sampled every 20 seconds. Formula contract requires at least 20 snapshots, strictly increasing timestamps, no gap >60 seconds, latest age <=60 seconds and future tolerance 5 seconds.
- This is sampled low-frequency OFI, not HFT event-stream OFI. Depth slippage is a fixed-notional diagnostic, not an execution guarantee. History resets on process restart.
- Public OHLCV-only fixture has no depth history, so Batch 21 is correctly 0/2 active there. Effective/realized spread and Lee-Ready remain blocked until quote snapshots can be synchronized with each trade.
- Registry: 151 (20 core +131 batch evaluators). Exact catalogue coverage: 127/228; 101 pending. Four helpers are outside the catalogue. Capacity test: 598 (151 actual +447 synthetic capacity-only entries).
- Source commits: `9294c4bc39994c9cf48e10c6efde61cbd3b6c5996` (formula engine), `301f0eaec36653cc44e284763b6330a313269ab6` (feeder history), `bc9cd2c6446adca703bed092c7b4b05eb24e7171` (view input). Tests: `ed61587c20d3abc99762fce745d866adb8a4a3b7`, `6e59654c4ff06507b08f3396fe775d90d5687f4c`, `cd19ca314f354f08a591c111ab27002387ae6062`, `dba2f7ab1d106f5d0ba05d9aa039e273efdf170f`.
- Browser bundle was regenerated with pinned esbuild 0.25.12 and committed as `70c1ee812442f159e232e32b2d3dcd7a32a3305d` (129,030 bytes); `node --check` passed. `public/quant.html` cache-bust updated in `baf5f71ac26051701fd4fa38003e28d7929c0e7b`. A test now asserts every registered formula ID appears in the generated bundle. Hostless Build and LIVE remain separate, unverified release gates.


## Browser bundle integration — 2 December 2026

- Built `src/quant/browser-entry.ts` using pinned `esbuild@0.25.12`, `--bundle --format=esm --target=es2022 --minify`.
- Generated `public/quant-live.js`: 129,030 bytes; workflow `Quant browser bundle #47` succeeded and `node --check` passed.
- Committed generated asset: `70c1ee812442f159e232e32b2d3dcd7a32a3305d`.
- Updated static page cache-bust query to `?v=20261202-b21`: `baf5f71ac26051701fd4fa38003e28d7929c0e7b`.
- Added realtime canvas test that compares every formula ID in `createDefaultEngine()` with the generated browser bundle: `b5ef244e11c665362624c32b70b9c68670a861ad`.
- This proves source-to-browser bundle consistency on the branch. It does not prove Hostless build or LIVE deployment.


## Batch 22 — closed paper-trade statistics — 2 December 2026

- Added `paper_profit_factor_risk_filter`, `paper_expectancy_risk_filter`, and `paper_risk_of_ruin_risk_filter`.
- PaperExecutionEngine now exposes a cloned closed-trade log (maximum 200 records) to QuantFormulaEngine. Formula input is paper-only and is not populated from private exchange account history or live fills.
- Minimum 20 valid closed trades are required. Profit Factor is gross profit / gross loss mapped to a bounded quality score. Expectancy is mean PnL percent on margin mapped to a bounded quality score.
- Risk-of-Ruin uses a deterministic empirical bootstrap (1,000 paths × 100-trade horizon) against a 50% starting-equity threshold; output is survival probability. It requires the initial strategy equity point and does not claim calibrated ruin probability.
- The public OHLCV-only fixture has no paper trade log, so Batch 22 is registered but 0/3 active there. Missing/malformed/stale trade history returns null. History is in-memory only.
- Registry: 154 (20 core +134 batch evaluators). Exact catalogue coverage: 130/228; 98 pending. Four helpers remain outside the catalogue. Capacity test: 601 (154 actual +447 synthetic capacity-only entries).
- Batch 22 browser bundle regenerated with pinned esbuild 0.25.12 and committed as `880104f486ffeb1c919600e24734f0091ebef947` (131,042 bytes; build workflow #64 and `node --check` PASS). Cache-bust updated to `?v=20261202-b22` in `bf07a0c86f6c1e308b0b030809f9cd41114ac74e`; UI test updated in `50d7ac66ef8d20d6ade6337fc382e086d3e4e535`. Bundle consistency test now compares all 154 registered formula IDs with the generated asset. Exact-head CI is being rerun; no Hostless/LIVE deployment claim.


## Batch 22 browser bundle refresh — 2 December 2026

- Quant browser bundle workflow #64 built the Batch 22 browser entry with pinned esbuild 0.25.12; `node --check` passed.
- Generated asset `public/quant-live.js`: 131,042 bytes; committed as `880104f486ffeb1c919600e24734f0091ebef947`.
- Static page cache-bust set to `?v=20261202-b22` in `public/quant.html`, commit `bf07a0c86f6c1e308b0b030809f9cd41114ac74e`.
- Workspace UI test updated for the cache version in `50d7ac66ef8d20d6ade6337fc382e086d3e4e535`.
- Realtime canvas regression asserts every formula ID in the 154-entry registry appears in the bundle. Exact-head CI run is pending after these updates.


## Batch 22 exact-head CI — 2 December 2026

Validated PR head: `99c3285c63eeee090d7bacd4ca349daeb3a1c351`.

| Workflow | Run | Result |
|---|---:|---|
| RADAR AI tests | #2831 | PASS — 382/382 Node tests, strict TypeScript, Python offline tests, disposable PostgreSQL smoke tests |
| RADAR AI security scans | #1230 | PASS — Gitleaks + Trivy |
| Quant Scientific CI | #306 | PASS — offline scientific stack |
| Quant browser bundle | #71 | PASS — pinned esbuild build and browser syntax check |

The generated Batch 22 bundle is committed separately as `880104f486ffeb1c919600e24734f0091ebef947`; cache-bust is `?v=20261202-b22`. These are GitHub branch/CI results only. Hostless Build and verified LIVE deployment remain unverified.


## Batch 23 — hierarchical allocation, beta exposure and paper EQ statistics — 2 December 2026

- Added `hierarchical_risk_parity_sizing` (SIZING), `beta_adjusted_exposure_sizing` (SIZING), `discrete_kelly_sizing` (SIZING), `optimal_f_sizing` (SIZING) and `probabilistic_sharpe_ratio_risk_filter` (RISK_FILTER).
- HRP reuses the batch-18 exact-openTime multi-asset return panel. It builds a correlation-distance matrix, a deterministic single-linkage dendrogram, then allocates by recursive bisection with inverse-variance cluster weights. The exposed scalar is the current asset's weight; the full vector is internal research state, not an order.
- Beta-Adjusted Exposure maps verified benchmark beta to `clamp(1/|beta|, 0, kellyCap)`; beta at/near zero fails closed. It is not a hedge ratio or executable exposure.
- Discrete Kelly and Vince Optimal f consume only at least 20 closed simulated-paper trades. Discrete Kelly uses `p - (1-p)/b`; Optimal f uses a deterministic 0.01…1.00 grid maximising mean log compound growth with the largest loss as normaliser. Both are capped by `kellyCap` and cannot place orders.
- PSR requires at least 60 strategy-equity log returns with strictly increasing, positive equity. It annualises with the observed interval and adjusts for skew/kurtosis against a zero target Sharpe. It is a bounded diagnostic, not a p-value or validated edge.
- Public BTC/ETH OHLCV fixtures have aligned multi-asset history but no paper trades or strategy EQ, so HRP and Beta Exposure are active while Kelly, Optimal f and PSR are correctly null.
- Registry: 159 (20 core +139 batch evaluators). Exact catalogue coverage: 135/228; 93 pending. Four helpers remain outside the catalogue. Capacity test: 606 (159 actual +447 synthetic capacity-only entries).
- Browser bundle regenerated locally with pinned esbuild 0.25.12 and cache-bust moved to `?v=20261202-b23`. Node tests pass 387/387 and strict TypeScript is clean. Exact-head CI, PR merge, Hostless Build and LIVE remain separate unverified gates. Live trading and withdrawals stay OFF.

## Batch 24 — Vasicek and jump-diffusion models — 3 December 2026

- Added `vasicek_model_signal`, `merton_jump_diffusion_risk_filter`, and `kou_double_exponential_jump_risk_filter` in `src/quant/quantFormulaBatch24.ts`; default registration is wired through `src/quant/quantEngine.ts`.
- Vasicek fits a stable discrete AR(1) transition to timestamp-validated log returns and emits a bounded one-step conditional-return forecast scaled by residual volatility. It is unavailable for unstable/non-mean-reverting fits.
- Merton estimates a normal jump component from robust MAD-detected outliers and returns the estimated diffusion share of total variance. It requires at least three jumps.
- Kou estimates asymmetric positive/negative exponential jump-tail second moments from the same observed return stream. It requires at least six jumps and three in each tail. This is an empirical moment approximation, not a full likelihood fit.
- All formulas require at least 60 returns and strictly increasing, equally spaced candle timestamps. Malformed, irregular, short or flat data fail closed. No external feed or synthetic proxy is introduced. A follow-up hardening commit also rejects non-finite evaluation time and any future-dated candle (`openTime > context.now`); regression coverage added.
- Test coverage added in `test/quant-formula-batch24.test.js`: role/registry, deterministic synthetic mean-reversion and jump fixtures, distinct Merton/Kou outputs, and short/flat/malformed/irregular input rejection.
- Current source registry after Batch 31: **174** (20 core +154 batch evaluators). Exact catalogue coverage: **150/228**; **78 pending**. Four helper evaluators remain outside the catalogue.
- Research-only: unit tests do not establish predictive edge. Walk-forward/OOS validation and calibration remain mandatory. No live trading, withdrawals, or order path enabled.
- Browser bundle, exact-head CI, merge, Hostless Build and LIVE remain separate release gates until verified.


## Batch 25 — GBM drift signal and fixed-fractional sizing — 3 December 2026

- Added `geometric_brownian_motion_signal` (SIGNAL): strict 60-return minimum, equally spaced timestamp validation, no future candles; sample log-return drift/variance and GBM log-drift correction over the configured Monte Carlo horizon. It is a bounded conditional drift diagnostic, not a predictive guarantee or proof of GBM assumptions.
- Added `fixed_fractional_sizing` (SIZING): returns the configured strategy-equity risk budget fraction, capped by the Kelly ceiling. It is explicitly a risk budget, not a notional exposure or executable order. SIZING is never aggregated into directional alpha.
- Dedicated Batch 25 tests cover role/registration, deterministic GBM output, risk-budget output and fail-closed malformed/short/flat/irregular/future inputs.
- Registry: **164** (20 core +144 batch). Exact catalogue coverage: **140/228**; **88 pending**. Four helper evaluators remain outside the catalogue.
- Browser bundle, public fixture report, exact-head CI and release are pending for this batch. Live trading and withdrawals remain OFF.


## Batch 26 — trade-level realized volatility — 3 December 2026

- Added three `RISK_FILTER` evaluators over the actual timestamped Binance aggregate-trade input: realized variance, downside realized semivariance, and Barndorff-Nielsen/Shephard bipower variation diffusion share.
- Requires at least 61 prints / 60 log returns, increasing aggTrade IDs, nondecreasing timestamps, positive finite prices and quantities, latest print age <=180 seconds and future tolerance <=5 seconds. Missing/stale/malformed data fails closed; no candle proxy.
- Realized variance safety score decreases monotonically as observed realized variance increases. Semivariance safety score is one minus downside-variance share. Bipower score is the bounded BV/RV diffusion share. These are sample-window risk diagnostics, not calibrated forecasts or execution controls.
- Registry: **167** (20 core +147 batch). Exact catalogue coverage: **143/228**; **85 pending**. Four helper evaluators remain outside the catalogue.
- Batch26 tests, public-data report and generated browser bundle are pending exact-head CI and must not be counted as released before checks pass. Live trading and withdrawals remain OFF.


## Batch 27 — Information Ratio from strategy equity — 3 December 2026

- Added `information_ratio_risk_filter` using exact-timestamp aligned `equityCurve` and benchmark candle closes. Computes active log returns, sample tracking error, and annualized IR using the selected timeframe's periods/year; maps it monotonically to a bounded [0,1] quality/risk score.
- Requires at least 61 positive finite strategy-equity points / 60 active-return observations, exact benchmark timestamp matches, strictly increasing and equally spaced points at the declared timeframe interval, no future observations, and nonzero tracking error. Missing/misaligned strategy EQ fails closed; no asset-price proxy.
- Registry: **168** (20 core +148 batch). Exact catalogue coverage: **144/228**; **84 pending**. Four helper evaluators remain outside the catalogue.
- Public OHLCV-only fixture has no strategy equity ledger, so Batch27 is registered but unavailable. Exact-head CI and generated browser/report artifacts remain pending. Live trading and withdrawals remain OFF.


## Batch 28 — Fixed Ratio Sizing with explicit Delta — 3 December 2026

- Added `fixed_ratio_sizing` (SIZING) using the Ryan Jones progression formula from cumulative strategy-equity profit and explicitly configured `fixedRatioDeltaUsd`.
- Added `fixedRatioDeltaUsd` to engine configuration with default **0**. Zero disables the formula; BOS must set a deliberate Delta. No default capital threshold is fabricated.
- Output is a bounded equity-risk budget fraction (`contracts × riskBudgetFraction`, capped by `kellyCap`), not notional, a literal exchange contract count or an order. Requires valid strategy EQ; malformed/future timestamps and invalid Delta fail closed.
- Registry: **169** (20 core +149 batch). Exact catalogue coverage: **145/228**; **83 pending**. Four helper evaluators remain outside the catalogue.
- Exact-head CI, generated browser bundle and public fixture report pending. Public OHLCV-only fixture correctly leaves Fixed Ratio unavailable because there is no strategy EQ and Delta defaults to zero. Live trading and withdrawals remain OFF.


## Batch 29 — Variance Gamma Process tail-risk filter — 3 December 2026

- Added `variance_gamma_process_risk_filter` (RISK_FILTER) with method-of-moments parameter estimation from at least 120 equally spaced log returns. Uses excess kurtosis for `nu`, solves the VG standardized skew relation for shape, and verifies finite drift/diffusion/jump parameters.
- Emits a bounded tail-risk quality score based on fitted VG tail burden; not an MLE, p-value, probability or directional forecast. Requires positive variance, excess kurtosis >0.05, feasible skew, finite parameters, no future/irregular timestamps. Missing/light-tail/invalid data fails closed.
- Registry: **170** (20 core +150 batch). Exact catalogue coverage: **146/228**; **82 pending**. Four helper evaluators remain outside the catalogue.
- Exact-head tests, generated browser bundle and public fixture report pending. Live trading and withdrawals remain OFF.


## Batch 30 — Two-Scale RV, Realized Kernel and BNS Jump Test — 3 December 2026

- Added three `RISK_FILTER` evaluators from actual aggregate trades: two-scale realized variance (K-grid coarse RV average minus fine-RV noise correction with finite-sample factor), Bartlett realized kernel (sqrt(n) bounded bandwidth), and BNS jump test (RV/BV plus tripower quarticity).
- Requires >=121 aggTrade prints /120 returns, strictly increasing trade IDs, nondecreasing timestamps, positive finite prices/quantities, latest print age <=180s and future tolerance <=5s. Missing/stale/malformed data fails closed; no OHLCV proxy.
- Outputs are bounded relative safety scores; BNS is not a p-value. All are research diagnostics, not execution guarantees.
- Registry: **173** (20 core +153 batch). Exact catalogue coverage: **149/228**; **79 pending**. Four helper evaluators remain outside the catalogue.
- Exact-head tests, generated browser bundle and public fixture report pending. Public OHLCV-only fixture correctly leaves Batch30 unavailable. Live trading and withdrawals remain OFF.


## Batch 31 — CPPI strategy-equity sizing — 3 December 2026

- Added `cppi_sizing` (SIZING): risky allocation = multiplier × equity cushion / current equity, capped by `kellyCap`.
- Added explicit `cppiFloorFraction` and `cppiMultiplier` config; both default to **0**, so CPPI remains disabled until BOS supplies parameters. No arbitrary risk floor or multiplier.
- Requires at least two positive finite strategy-equity points with strictly increasing non-future timestamps. Missing/malformed equity or invalid parameters fail closed; at/below floor returns zero allocation.
- Registry: **174** (20 core +154 batch). Exact catalogue coverage: **150/228**; **78 pending**. Four helper evaluators remain outside the catalogue.
- PR #258 merged to `develop` as `0d2d75a5eb811e13d6d2493dbb93bfcff1f9df76`. Exact-head CI passed: 420/420 Node tests, strict TypeScript, Python offline tests, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle. Generated bundle/report synchronized. Public OHLCV-only fixture leaves CPPI unavailable without strategy EQ/parameters. Live trading and withdrawals remain OFF.


## Batch 32 — Transfer Entropy directional signal — 3 December 2026

- Added `transfer_entropy_directional_signal` using exact timestamp-aligned peer and target candle closes converted to log returns. It estimates (I(Y_t;X_{t-1}\mid Y_{t-1})) in bits in both directions.
- Uses four equal-frequency states derived once per complete series and 24 deterministic circular-shift surrogates to subtract a finite-sample null mean. The direction with stronger adjusted information flow contributes the sign of its latest return; output is bounded [-1,1].
- Requires >=256 returns, exact peer timestamp equality, strictly increasing timeframe-spaced candles, positive finite closes and no future observations. Missing/irregular/flat/short/misaligned data fails closed.
- It is a research directional heuristic, not proof of causality, p-value or validated predictive edge. Walk-forward/OOS, multiple-testing and fee/slippage validation remain required.
- Registry: **175** (20 core +155 batch). Exact catalogue coverage: **151/228**; **77 pending**. Four helper evaluators remain outside the catalogue.
- Dedicated synthetic causal-direction and fail-closed tests are added. PR #261 merged as `e28581c018323dab6bfe834175f414852ca4a23a`; exact-head CI passed (425/425 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy and browser bundle). Generated bundle/report synchronized. Public fixture has raw score 1.0, an in-sample historical diagnostic only. Live trading and withdrawals remain OFF.


## Batch 33 — Ledoit-Wolf and Copula Tail Dependence — 3 December 2026

- Added Ledoit-Wolf covariance reliability (RISK_FILTER): shrinkage intensity toward scaled identity using centered exact-aligned multi-asset returns, sample covariance and fourth cross-moments. Emits bounded 1 - shrinkage. Requires >=256 returns and >=3 assets.
- Added empirical Copula Tail Dependence (RISK_FILTER): lower/upper 10% joint-tail probabilities with Jeffreys smoothing, aggregated as one minus worst-tail dependence. Requires >=256 returns and >=2 assets.
- Both require strictly increasing timeframe-spaced candles, exact timestamp equality, positive finite closes and no future observations. Invalid/missing/flat/short/misaligned inputs fail closed.
- Registry: **177** (20 core +157 batch); exact catalogue coverage **153/228**; **75 pending**. Four helper evaluators remain outside catalogue.
- Dedicated tests cover formula roles, estimator bounds, synthetic tail-dependence contrast and fail-closed inputs. PR #263 merged as `3c5d7ef1371c27270673d05ed878b02a0f888581`; exact-head CI passed: 429/429 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, browser bundle and branch policy. Generated bundle/report synchronized. Public fixture shows Copula active and Ledoit-Wolf unavailable due only two assets. Live trading/withdrawals remain OFF.


## Batch 34 — PCA and Marchenko-Pastur — 3 December 2026

- Added PCA market-factor signal (SIGNAL): standardized exact-aligned multi-asset returns, symmetric Jacobi eigendecomposition, leading PC loading sign anchored to target asset, and latest factor shock normalized to [-1,1]. Requires >=256 returns and >=3 assets.
- Added Marchenko-Pastur signal-variance fraction (RISK_FILTER): eigenvariance above the theoretical upper noise edge (1+sqrt(p/n))², divided by total eigenvariance. Requires >=256 returns and >=3 assets.
- Both require exact peer timestamp equality, strictly increasing timeframe-spaced candles, positive finite closes and no future data; flat peers are excluded, insufficient valid assets fail closed.
- Registry: **179** (20 core +159 batch); exact catalogue coverage **155/228**; **73 pending**. Four helper evaluators remain outside catalogue.
- Dedicated tests cover registration, synthetic common-factor direction, common-vs-independent eigenvariance and fail-closed inputs. PR #265 merged as `7a015e6242c95abce24999949d7776b04b40e41b`; exact-head checks passed: 433/433 Node tests, strict TypeScript, Python, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle. Generated bundle/report synchronized (160,570 bytes). Public BTC/ETH fixture: 179 registered /133 active; Batch34 correctly inactive with only two aligned assets. Live trading/withdrawals remain OFF.


## Batch 35 — Hawkes Self-Exciting Process — 3 December 2026

- Added `hawkes_trade_flow_signal` (SIGNAL) using separate exponential Hawkes fits for buy- and sell-aggressor arrivals from actual Binance aggregate trades. The coarse-grid profile-likelihood search constrains branching ratio to [0,0.9], profiles baseline intensity and emits bounded terminal intensity imbalance.
- Requires >=200 fresh trades, >=30 events per side, >=30s span, strictly increasing IDs, nondecreasing timestamps, positive finite prices/quantities, no >5s future events and latest event <=180s old. No OHLCV proxy. This is a research estimator, not continuous MLE, p-value, causal proof or validated forecast.
- PR #267 merged as `729bdb5ea53fed70bb471bbe4a1c29efd88a865b`; exact-head checks passed: 437/437 Node tests, strict TypeScript, Python, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle.
- Registry **180** (20 core +160 batch); exact catalogue coverage **156/228**, **72 pending**; four helpers outside catalogue. Public OHLCV fixture 180 registered /133 active; Hawkes unavailable as no aggregate trades are present. Live trading/withdrawals remain OFF.


## Batch 36 — Observed Markov Regime Switching — 3 December 2026

- Added `markov_regime_switching_risk_filter` (RISK_FILTER): 20-return rolling realized volatility is split into observed low/high states at the median; a two-state first-order transition matrix is estimated with Beta(1,1) smoothing; the output is next-bar low-volatility safety score.
- This is an observed-state Markov model, not a latent Hamilton switching-AR or HMM. The separate HMM catalogue row remains pending and must not be marked covered by this evaluator.
- Requires >=80 returns, exact timeframe spacing, positive finite closes, no future data, >=8 transitions from each state and non-degenerate volatility. Short/flat/malformed/irregular data fail closed.
- PR #269 merged as `4b8988e885b4ffd937b5b46e327b92055d7cc1f3`; exact-head CI: 440/440 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific, Gitleaks, Trivy, source policy and browser bundle PASS.
- Registry **181** (20 core +161 batch); exact catalogue coverage **157/228**, **71 pending**; four helpers outside catalogue. Public fixture 181 registered /134 active; observed Markov filter active at 0.0354609929 in that sample. Live trading/withdrawals remain OFF.


## Batch 37 — Hidden Markov Model volatility regime — 3 December 2026

- Added `hidden_markov_regime_risk_filter` (RISK_FILTER): deterministic two-state Gaussian latent-regime model over log absolute returns; quartile-seeded hard-EM state assignment, Gaussian emissions, Beta(1,1)-smoothed transitions and normalized log-space forward posterior.
- Explicit limitation: hard-EM approximation, not Baum-Welch soft-EM or full MLE. State labels are ordered by emission centers to resolve label switching. Score is a research next-bar low-volatility safety heuristic, not a calibrated probability or validated edge.
- Requires >=80 returns, >=10 observations per state, >=8 outgoing transitions per state, exact timeframe spacing, positive finite closes and no future data. Missing/short/flat/irregular/malformed/unidentifiable input fails closed.
- PR #272 merged to `develop` as `5e9f44bc85f6e42b97958ffa7d5f4a9933b85081`; exact-head CI passed 443/443 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle. Current coverage after Batch37: **158/228**, 70 pending; registry 182.
- Public BTC/ETH M5 fixture activates HMM on this historical sample; not performance or OOS evidence. Live trading and withdrawals remain OFF. Live trading/orders/withdrawals and paid resources remain OFF; no main/Hostless deployment claim.


## Batch 38 — CIR variance-state volatility-normalized signal — 3 December 2026

- Added `cir_variance_state_signal` (SIGNAL) from non-overlapping five-return realized-variance states. Fits the exact discrete CIR conditional mean by inverse-current-variance weighted conditional-moment regression; estimates variance-of-variance from standardized CIR conditional residuals.
- Forecast variance scales the latest 20-return signed drift and shrinks it using estimated next-state uncertainty. Positive/negative scores indicate positive/negative recent return drift after CIR volatility scaling. This is not continuous-time MLE, calibrated probability or validated predictive edge.
- Requires >=60 variance states /300 returns, positive finite closes, exact timeframe spacing, no future candles, identifiable 0<decay<1, positive long-run variance and non-degenerate residual variance. Invalid/short/flat/irregular/malformed inputs fail closed.
- PR #276 merged to `develop` as `271faab8c5844d5cb69f30ff229668b287049df9`. Exact-head `080b5ffbb62435ea96a2f9f00b999b758aa9b86a`: 446/446 Node tests, strict TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Current exact catalogue coverage **159/228**, **69 pending**; registry **183** (20 core +163 batch), four helpers outside catalogue. Bundle 170,660 bytes; public BTC/ETH M5 fixture 183 registered /135 active; CIR null because the public sample fails the model's stable fit guards. Synthetic positive/negative drift tests pass.
- Production main/Hostless unchanged/unverified; live trading/orders/withdrawals and paid resources remain OFF.


## Batch 39 — Path-dependent Monte Carlo drawdown risk — 4 December 2026

- Added `monte_carlo_path_risk_filter` (RISK_FILTER), a distinct 24-bar maximum peak-to-trough drawdown estimator. It fits Gaussian log-return moments to the latest 120–250 valid returns, simulates 2,048 deterministic seeded paths, estimates the 95th percentile of path maximum drawdown, and maps it against a heuristic 3-sigma horizon budget to [0,1].
- This is path-dependent drawdown risk, not one-period VaR, not a calibrated account risk limit and not a predictive edge. It does not model volatility clustering, jumps, fees, funding, slippage or liquidity.
- Requires >=120 returns, positive finite closes, exact timeframe spacing, increasing timestamps, no future observations and non-degenerate sample volatility. Short, flat, irregular, malformed and future-dated data fail closed.
- Public BTC/ETH M5 fixture: **184 registered /136 active**; Batch39 is active on this specific fixture. This is an in-sample diagnostic only.
- Target exact catalogue coverage: **160/228**, **68 pending**; registry **184** (20 core +164 batch), four helpers outside catalogue.
- Audit note: the existing Monte Carlo VaR row remains a one-period/24-bar tail-loss estimator; Batch39 is path maximum-drawdown, a distinct statistic. Antithetic Variates is covered by Batch40 as an expected-drawdown estimator that requires negative paired-payoff covariance. Sobol remains pending; do not count Batch39 or Batch40 as Sobol coverage.
- PR #278 branch was synchronized with current develop after its initial CI pass; exact synchronized-head CI is pending. Live trading/orders/withdrawals and paid resources remain OFF; production main/Hostless unchanged/unverified.


## Batch 40 — Antithetic Variates expected drawdown — 4 December 2026

- Added antithetic_variates_drawdown_risk_filter (RISK_FILTER), using 1,024 antithetic pairs (2,048 total 24-bar Gaussian paths). Each pair simulates Z and -Z and calculates each path's maximum peak-to-trough log drawdown; expected drawdown is estimated from pair-averaged payoffs.
- The evaluator checks sample covariance between paired payoffs and returns a score only when covariance is negative, the empirical condition for variance reduction relative to independent paths at the same total path count. If not observed, it returns unavailable; it does not assume antithetic variates always reduce variance.
- Distinct from Batch39 p95 path drawdown and existing one-period Monte Carlo VaR. The heuristic 3-sigma budget is not a calibrated account limit or predictive edge; Gaussian assumptions omit jumps, volatility clustering, fees, funding, slippage and liquidity.
- Exact-head PR #282 passed 453/453 Node tests, strict TypeScript, Python offline tests, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle; merged to develop as ee554123bd755636aad7b4db4b68ecdd10e4e52a.
- Generated browser bundle 174,866 bytes; cache quant-live.js?v=20261204-b40. Public checksum-verified BTC/ETH M5 report: 185 registered /137 active; Batch39 raw 0.2543125513 and Batch40 raw 0.6060726666 on this sample only. These are in-sample diagnostics, not returns or profitability.
- Exact catalogue coverage 161/228; 67 remain. Registry 185 (20 core +165 batch), four helpers outside catalogue. Sobol remains pending.
- Production main and Hostless remain unchanged/unverified. Live trading/orders/withdrawals and paid resources remain OFF.


## Batch 41 — Joe-Kuo Sobol Quasi-Monte Carlo expected drawdown — 4 December 2026

- Added sobol_qmc_expected_drawdown_risk_filter (RISK_FILTER) using 24 true Sobol dimensions from the Joe-Kuo new-joe-kuo-6.21201 direction-number set, 32-bit direction-number recurrence, Gray-code ordering, deterministic per-dimension digital XOR shifts and 2,048 points (2^11) for a 24-bar path. No repeated 1D dimensions, Halton substitution or fabricated direction numbers.
- Gaussian innovations are generated by Acklam inverse-normal CDF. The estimator averages maximum peak-to-trough log drawdown over 2,048 paths and maps it against a heuristic 3-sigma horizon budget to [0,1]. This estimates the same expected path drawdown statistic as Batch40 using a distinct QMC sampling design; it is not a new alpha signal.
- Tests lock canonical Joe-Kuo 2D prefix points, 24D stratification under digital shifts, inverse-normal quantiles, deterministic output, malformed/short/flat/irregular/future data rejection, and a 12-replicate smooth 24D integral variance comparison against pseudo-random Monte Carlo.
- Public checksum-verified BTC/ETH M5 fixture: **186 registered /138 active**; Batch41 raw 0.6098334706 on this sample. In-sample diagnostic only, not return or profitability.
- Exact catalogue coverage **162/228**, **66 remain**; registry **186** (20 core +166 batch), four helpers outside catalogue. Sobol now covered; other catalogue entries remain to be audited and implemented or explicitly marked BLOCKED_INPUT.


## Batch 42 — Pair hedge-ratio SIZING evaluators — 5 December 2026

- Added `total_least_squares_hedge_ratio_sizing`: Deming/orthogonal (TLS) hedge ratio estimated from exact-time-aligned **log price levels** of the target and the configured `benchmarkSymbol`. The closed-form equal-error-variance eigen solution corrects the OLS attenuation caused by noise in both series. This is distinct from the existing price-level OLS `hedge_ratio_beta` and the `rolling_ols_hedge_stability_risk_filter` diagnostic.
- Added `rolling_beta_hedge_ratio_sizing`: ordinary least-squares slope of target on peer **log returns** using only the most recent 60 aligned observations. This is distinct from the full-sample price-level OLS hedge beta and from the stability diagnostic.
- Both emit a bounded, non-directional magnitude `|beta| / (1 + |beta|)` in [0,1] through the separate SIZING path. They are research sizing inputs, never alpha, never a capital recommendation and never connected to order execution.
- Strict input contract: >=257 candles per side, exact openTime equality, strictly increasing timeframe-spaced timestamps, no future or duplicate candles, positive finite closes, non-degenerate return variance and a benchmark peer series. Missing/misaligned/flat/short data fails closed.
- Registry **188** (20 core +168 batch); exact catalogue coverage **165/228**, **64 remain**; four helpers outside the catalogue. Offline checksum-verified BTC/ETH M5 fixture: **188 registered /138 active**; the two new formulas are unavailable on that two-asset sample because it does not satisfy their strict alignment/sample contract. No in-sample score is claimed for them.
- Verification: `node --test test/quant-formula-batch42.test.js` 5/5, including a synthetic noise-in-both-series test where TLS is closer to the true slope than OLS, a rolling-window beta test, sign-invariance and fail-closed cases. Local `npm test` on the working head: **543/543 passed**. Strict TypeScript clean. Remote security/scientific/PostgreSQL/browser gates must still pass on the pushed exact head before merge.
- Live orders, withdrawals, paid services and production deployment remain OFF/unverified.
- Direction-number provenance: Joe & Kuo (2008), new-joe-kuo-6.21201, BSD-3-Clause; SciPy's QMC Sobol implementation and published Joe-Kuo reference data used for independent validation.
- Exact-head CI for original code commit c9a19d0fe734ecb1622e4273ecb4d2b1bf2a851b passed all test/security/scientific/browser workflows; a CI-generated public-report commit followed. Re-run all checks on the latest branch head before merge.
- Live trading/orders/withdrawals and paid resources remain OFF; production main/Hostless unchanged/unverified.


## Batch 43 — Phillips-Perron Newey-West stationarity — 5 December 2026

- Added `phillips_perron_stationarity_risk_filter` (RISK_FILTER): one-lag ADF-style regression on the last 250 log prices with a Bartlett/Newey-West HAC variance correction. Bounded logistic score against an approximate 5% reference; explicitly NOT a MacKinnon p-value, full critical-value test, causal claim or predictive edge.
- Distinct from `augmented_adf_stationarity_risk_filter`: the PP evaluator corrects the t-statistic for residual autocorrelation and heteroskedasticity rather than using the simple ADF statistic.
- Requires 100+ finite positive closes, non-degenerate variance, finite HAC variance; flat/short/malformed/singular input fails closed.
- Registry **189**; exact catalogue coverage **165/228**, **63 remain**; four helpers outside catalogue. Checksum-verified BTC/ETH M5 report: **189 registered /139 active**.
- Verification: `node --test test/quant-formula-batch43.test.js` **3/3**; `npm test` **577/577**; strict TypeScript clean; browser bundle regenerated.
- Live orders/withdrawals/paid services and production deployment remain OFF/unverified.


## Batch 44 — Zivot-Andrews Model C and HAR-RV — 5 December 2026

- Added zivot_andrews_stationarity_risk_filter using the one-break intercept-and-trend (Model C) ADF regression. The lagged log-price level is an explicit regressor; the statistic is the minimum t-statistic for its coefficient across the 15%-85% break window.
- Corrected the prior draft defect: it had regressed returns on a time trend and lagged return, then labelled the trend coefficient as the unit-root statistic. The corrected implementation uses the lagged level and the full OLS covariance diagonal for its standard error. Singular break fits are skipped; all-invalid samples fail closed.
- Added har_realized_volatility_signal, an OLS HAR-RV one-step forecast from daily, weekly and monthly squared-return aggregates, emitted only as volatility-scaled last-return momentum.
- Batch44 has deterministic tests for constant log-price translation invariance, structural-break input, malformed/flat/short samples, bounded roles and repeatability. The statistic is not a p-value or full critical-value test; neither formula proves predictive edge.
- Exact catalogue coverage 167/228, 61 remain; registry 191 (20 core +171 batch), four helpers outside catalogue. Public BTC/ETH M5 fixture: 191 registered /141 active.
- NEXUS Edge runtime now registers Batch42, Batch43 and Batch44, fixing the previous 186 runtime evaluators vs 189 source evaluators before this slice.
- Live orders, withdrawals, paid resources and production deployment remain OFF/unverified.


## Batch 45 — DCC-GARCH conditional correlation risk — 5 December 2026

- Added dcc_garch_correlation_risk_filter using exact timestamp-aligned close histories for 2–8 assets. It fails closed on absent, short, flat, duplicate, future, misaligned or irregular candle inputs; it does not substitute OHLCV proxies for missing peers.
- Stage one: each asset uses a deterministic constrained-grid GARCH(1,1) profile-QMLE to estimate conditional variance and standardized residuals.
- Stage two: pairwise DCC(1,1) conditional correlations use a deterministic constrained-grid profile-QMLE. Output is one minus mean absolute latest conditional correlation across valid asset pairs, in [0,1], as a RISK_FILTER (1 = lower correlation risk; 0 = higher).
- This is a two-step grid-QMLE research implementation, not full continuous MLE, a p-value, a calibrated risk limit or a directional signal. Require walk-forward/OOS stability and fees-aware portfolio validation before strategy promotion.
- Exact catalogue coverage 168/228; 60 remain. Registry 192 (20 core +172 batch), four helpers outside catalogue. NEXUS Edge runtime registers Batch45 and the browser bundle/report are regenerated in CI.
- Live orders, withdrawals, paid resources and production deployment remain OFF/unverified.


### Batch45 integration verification — 5 December 2026
- PR #331 merged to develop at 4be49ae31bbfbff11902081aa975b9e8c7d56013; exact PR head 297f9be38046fd2abc4971e24bbf163ae3543af5.
- Post-merge CI: 586 Node tests passed /0 failed; Python offline 60 tests with 8 optional-dependency skips; Gitleaks and Trivy passed. Exact-head strict TypeScript, NEXUS Edge, disposable PostgreSQL and browser bundle/report passed.
- Public BTC/ETH fixture: 192 registered /142 active; Batch45 active 1/1 with risk-approval score 0.1056787635 (higher conditional correlation reduces the score).
- Generated bundle 195,329 bytes, cache key 20261205-b45. Exact catalogue coverage 168/228; 60 remain. NEXT Batch46.


## Batch 46 — DTW pair signal and Johansen basket sizing — 9 December 2026

- Unified the two competing old Batch46 branches (#333 DTW, #337 Johansen) into one canonical `src/quant/quantFormulaBatch46.ts`, preserving both distinct methods. PRs #333/#337 are superseded by this branch; their branch history is intact.
- `dynamic_time_warping_pair_signal` (SIGNAL): exact timestamp-aligned closed candles, 80–250 bars, z-normalized log prices, Sakoe–Chiba constrained DTW, terminal residual z-score damped by path similarity; bounded [-1,1], fail-closed on short/flat/misaligned/duplicate/future/irregular or unclosed data.
- `johansen_basket_weights_sizing` (SIZING): 3–5 exactly aligned assets, 100–250 closed returns, rank-one generalized eigenproblem for VECM beta, L1-normalized absolute weights; returns current symbol's weight only. Not cointegration proof, p-value, capital allocation or directional alpha.
- Both source and NEXUS Edge engines register Batch46; registry **194** (20 core +174 batch), four helpers outside catalogue. Exact catalogue coverage **170/228**, **58 remain**.
- Local evidence: `node --test test/quant-formula-batch46.test.js` **9/9 PASS**; `npm test` **698/698 PASS**; generated bundle 205,550 bytes, cache key `20261209-b46`; checksum-verified BTC/ETH M5 report 194 registered /143 active, Batch46 1/2 active (DTW 0.1612213697; Johansen correctly null because the two-asset fixture cannot identify the 3-asset VECM system).
- Live orders, withdrawals, paid resources and production deployment remain OFF/unverified.


## Batch 47 — Kalman hedge, distance pair selection and square-root impact — 9 December 2026

- Added three distinct, contract-backed evaluators without adding a data provider: `kalman_filter_dynamic_hedge_ratio_sizing` (SIZING), `distance_method_pair_selection_signal` (SIGNAL) and `square_root_impact_law_sizing` (SIZING).
- Kalman hedge ratio is a scalar state-space beta on exactly aligned closed pair returns, bounded to an absolute hedge share; distinct from OLS/TLS hedge ratios and from the Kalman pair-spread SIGNAL.
- Distance-method selection ranks z-normalized cumulative-return SSD paths across peers and requires the nearest path to beat the runner-up by at least 20%; ambiguous or flat inputs fail closed.
- Square-root impact uses timestamped aggregate trades over 12 closed bars against closed-candle ADV and realized volatility; higher expected impact lowers the bounded research sizing suggestion. Missing/stale/duplicate/negative trade data fails closed.
- Registry **197** (20 core +177 batch), four helpers outside catalogue. Exact coverage **173/228**, **55 remain**. Source and NEXUS Edge engines both register Batch47.
- Local evidence: batch47 tests **7/7 PASS**; `npm test` **705/705 PASS**; bundle 209,721 bytes, cache key `20261209-b47`; checksum-verified BTC/ETH M5 report 197 registered /143 active and Batch47 0/3 active (pair peers and aggTrades are not populated in that fixture, so fail-closed null is correct).
- Live orders, withdrawals, paid resources and production deployment remain OFF/unverified.


## Batch 48 — VWAP, Johansen trace and Almgren–Chriss sizing — 9 December 2026

- Added three distinct contract-backed evaluators: `vwap_signal` (SIGNAL, closed-candle typical-price VWAP deviation), `johansen_trace_test_risk_filter` (RISK_FILTER, ridge-regularized rank-zero trace statistic on 3–5 aligned assets) and `almgren_chriss_market_impact_sizing` (SIZING, temporary impact plus risk-aversion horizon term from fresh aggTrades).
- The trace evaluator is deliberately a bounded research diagnostic, not an exact Johansen MLE, p-value or critical-value test. The sizing evaluator never enters directional alpha.
- Source and NEXUS Edge engines both register Batch48. Registry **200** (20 core +180 batch), four helpers outside catalogue. Exact coverage **176/228**, **52 remain**.
- Local evidence: batch48 tests **7/7 PASS**; `npm test` **712/712 PASS**; bundle 215,846 bytes, cache key `20261209-b48`; checksum-verified BTC/ETH M5 report 200 registered /144 active, Batch48 1/3 active (VWAP -0.3579960312; trace requires three aligned assets and sizing requires aggTrades, so both are correctly null on that fixture).
- Live orders, withdrawals, paid resources and production deployment remain OFF/unverified.
