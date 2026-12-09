# RADAR AI Quant Trading — BOS Master Formula Catalogue

This is the official handoff checklist for all AI/developer agents. Catalogue names, roles and data requirements below are preserved from BOS's message. Read this file before implementation to avoid duplicates.

## Verified count

- Entries present in the pasted list: **228**, not 230. The message says 230 but two entries are not present in the pasted text. Do not invent the missing two.
- Exact named catalogue entries currently registered as distinct TypeScript evaluators: **168**.
- Remaining entries not registered as distinct evaluators: **60**.
- Batch 1: 33/33 Trend & Momentum entries.
- Batch 2: 15 entries (5 mean-reversion + 10 volatility-family entries).
- Batch 3: 3 return-based statistical risk filters (Hurst R/S, Lo-MacKinlay Variance Ratio, Vol-of-Vol).
- Batch 4: 3 return-based statistical risk filters (DFA, Volatility Cone, Rolling Correlation).
- Batch 5: 1 return-based volatility estimator (GARCH(1,1), deterministic constrained profile QMLE).
- Batch 6: 2 asymmetric return-based volatility estimators (EGARCH(1,1), GJR-GARCH(1,1), deterministic profile-QMLE grids).
- Batch 7: 2 rank-based correlation risk filters (Spearman and Kendall Tau-b).
- Batch 8: 13 OHLCV-only volatility, volume and liquidity evaluators (close-to-close historical volatility, NATR, OBV, A/D, CMF, Chaikin Oscillator, MFI, Force Index, Ease of Movement, Volume Oscillator, Amihud, Roll and Corwin–Schultz).
- Batch 9: 11 return-distribution, tail-risk and deterministic resampling diagnostics (VaR families, CVaR, EVT-POT, Tail Ratio, Ljung–Box, Jarque–Bera, Block Bootstrap and Filtered Historical Simulation).
- Batch 10: 5 dependence/stationarity diagnostics (KPSS, Distance Correlation, Mutual Information, one-lag Granger and Lead-Lag Cross-Correlation).
- Batch 11: 6 downside/performance evaluators (Downside Deviation, Sortino, Omega, Gain-to-Pain, Upside Potential Ratio and Chandelier Exit).
- Batch 12: 2 statistical risk diagnostics (Augmented Dickey-Fuller with one lag and Engle ARCH-LM with five lags).
- Batch 13: 3 timestamp-aligned pair diagnostics (Engle–Granger cointegration, cointegrated spread z-score and OU half-life).
- Batch 14: 2 adaptive pair diagnostics (Kalman pair spread signal and rolling OLS hedge-ratio stability).
- Batch 15: 4 live order-book snapshot evaluators (Order Book Imbalance, Microprice Deviation, Bid-Ask Spread Risk Filter and Depth Liquidity Score).
- Batch 16: 4 separate SIZING evaluators (Continuous Kelly/Thorp, Fractional Kelly on strategy EQ, Volatility Targeting, ATR-Based Position Sizing).
- Batch 17: 5 strategy-equity RISK_FILTER evaluators (Maximum Drawdown, Average Drawdown, Calmar Ratio, Ulcer Index, Sharpe Ratio).
- Batch 18: 4 multi-asset SIZING evaluators (Inverse Volatility, Equal Risk Contribution/Risk Parity, Minimum Variance and Markowitz Mean-Variance).
- Batch 19: 6 aggregate-trade evaluators; 5 match catalogue rows (CVD, VPIN, Kyle's Lambda, rolling VWAP and Volume Profile POC/VAH/VAL), while AggTrade Count Imbalance is an additional helper not in BOS's 228 rows.
- Batch 20: 5 public derivatives evaluators (Raw Funding Rate, Funding Z-Score, OI Delta, OI/Volume, Global Long-Short Account Ratio).
- Batch 21: 2 timestamped depth-history evaluators (Best-Quote OFI and Depth-to-Slippage Curve).
- Batch 22: 3 closed paper-trade evaluators (Profit Factor, Expectancy, Risk-of-Ruin Survival Score).
- Batch 23: 5 evaluators (Hierarchical Risk Parity, Beta-Adjusted Exposure, Discrete Kelly, Optimal f, Probabilistic Sharpe Ratio).
- Batch 24: 3 return-series evaluators (Vasicek mean-reverting return signal, Merton normal-jump risk filter, Kou double-exponential jump risk filter).
- Batch 25: 2 evaluators (GBM log-drift signal and fixed-fractional equity risk-budget sizing).
- Batch 26: 3 aggTrade evaluators (realized variance, downside semivariance, and bipower-variation diffusion share).
- Batch 27: 1 strategy-equity evaluator (Information Ratio vs exact-aligned benchmark returns).
- Batch 28: 1 strategy-equity sizing evaluator (Ryan Jones Fixed Ratio, with explicit Delta configuration).
- Batch 29: 1 return-series risk evaluator (Variance Gamma method-of-moments tail-risk filter).
- Batch 30: 3 aggTrade risk evaluators (Two-Scale Realized Variance, Bartlett Realized Kernel, and BNS Jump Test).
- Batch 31: 1 strategy-equity sizing evaluator (CPPI with explicit floor and multiplier parameters).
- Batch 32: 1 timestamp-aligned peer-return Transfer Entropy directional signal with circular-shift null correction.
- Batch 33: 2 multi-asset risk filters (Ledoit-Wolf covariance reliability and empirical Copula Tail Dependence).
- Batch 34: 2 multi-asset factor diagnostics (PCA market-factor signal and Marchenko-Pastur signal-variance fraction).
- Batch 35: 1 aggTrade event-intensity signal (two-sided exponential Hawkes buy/sell intensity heuristic).
- Batch 36: 1 observed two-state Markov volatility-regime risk filter; distinct from the latent HMM catalogue row.
- Batch 37: 1 two-state Gaussian HMM volatility-regime risk filter using deterministic hard-EM initialization and forward posterior inference (not Baum-Welch).
- Batch 38: 1 CIR variance-state signal fitted from non-overlapping five-return realized-variance blocks using weighted conditional moments.
- Batch 39: 1 path-dependent Monte Carlo maximum-drawdown RISK_FILTER (24-bar Gaussian paths; deterministic seeded simulation).
- Batch 40: 1 Antithetic Variates expected-maximum-drawdown RISK_FILTER (1,024 antithetic pairs; only emits when paired payoff covariance is negative).
- Batch 41: 1 Joe-Kuo 24-dimensional Sobol QMC expected-drawdown RISK_FILTER (2,048-point digitally shifted net; no repeated or synthetic dimensions).
- Batch 43: 1 Newey-West Phillips-Perron stationarity RISK_FILTER from log-price residuals; score only, no p-value or full critical-value test.
- Batch 44: 1 Zivot-Andrews one-break stationarity RISK_FILTER (Model C regression with lagged level and full OLS covariance t-statistic) and 1 HAR-RV volatility-scaled momentum SIGNAL.
- Batch 45: 1 DCC-GARCH RISK_FILTER using exact timestamp-aligned 2–8 asset returns, two-step constrained-grid GARCH(1,1) standardization and DCC(1,1) conditional correlation; emits 1 minus mean absolute latest pair correlation (1 = lower correlation risk, 0 = higher), not a p-value or calibrated risk limit.
- Batch 42: 2 SIZING evaluators from exact-time-aligned pair data (Total Least Squares hedge ratio on log prices; rolling 60-return OLS beta). Non-directional, dimensionless magnitudes; no capital recommendation.
- Batch 16: 4 explicit SIZING evaluators (Continuous Kelly/Thorp, Fractional Kelly using strategy EQ, Volatility Targeting and ATR-Based Position Sizing).
- The engine also contains 20 legacy core evaluators. They are not automatically added to this count because several are combined features, diagnostics or approximate equivalents. Do not claim an exact catalogue row is complete based on name similarity alone.
- Current branch baseline after Batch48: **176/228** exact catalogue evaluators, **52 remain**, and **200** registered evaluators (20 core +180 batch); four research helpers remain outside the 228-row catalogue. The checksum-verified public BTC/ETH M5 fixture reports 200 registered /144 active; VWAP is active, while Johansen trace and Almgren–Chriss sizing are correctly unavailable there because the fixture has only two assets and no timestamped aggTrades. Registration/fixture availability is not evidence of OOS profitability or permission to trade. Batch46 is research-only and fail-closed; production main, Hostless and LIVE remain separate release gates.

## Already registered (168 exact catalogue entries)

**Group 1 — all 33 installed:** SMA, EMA, WMA, DEMA, TEMA, HMA, KAMA, VWMA, MACD, PPO, ADX/DMI, Aroon, Parabolic SAR, Supertrend, Ichimoku Cloud, Donchian Channel Breakout, Keltner Channel Breakout, RSI Wilder, Stochastic, Stochastic RSI, CCI, Williams %R, ROC, TRIX, Awesome Oscillator, Vortex, Coppock Curve, KST, Linear Regression Slope, Kalman Filter Trend, TSMOM, Cross-Sectional Momentum, Heikin-Ashi Trend.

**Group 2 — 11 installed:** Rolling Z-Score, Bollinger Bands, Bollinger %B, Connors RSI, Percentile Rank Reversion (Batch 2), Engle–Granger Cointegration, Cointegrated Pair Spread Z-Score, OU Pair Spread Half-Life (Batch 13), Kalman Adaptive Pair Spread Signal and Rolling OLS Hedge-Ratio Stability (Batch 14), and Funding Rate Z-Score (Batch 20). Pair formulas require aligned pair data; funding requires fresh derivatives history.

**Group 3 — 12 installed:** Close-to-Close Historical Volatility, Parkinson, Garman-Klass, Rogers-Satchell, Yang-Zhang, EWMA Volatility, ATR (combined ATR/NATR evaluator), NATR (independently exposed in Batch 8), Chaikin Volatility, Bollinger Bandwidth, Historical Volatility Percentile Rank, Volatility Regime Ratio.

Of the 228 supplied catalogue entries, **155** currently have distinct registered TypeScript evaluators through Batch34 and **73** remain pending or blocked by missing input contracts. ATR and NATR currently share one combined evaluator; NATR is not independently exposed as a separate output.

**Group 3 — 7 additional installed:** Vol-of-Vol (Batch 3), Volatility Cone (Batch 4), GARCH(1,1) (Batch 5), EGARCH(1,1) and GJR-GARCH(1,1) (Batch 6), Close-to-Close Historical Volatility and NATR (Batch 8).

**Group 5 — 15 additional installed:** Hurst Exponent (R/S), Lo-MacKinlay Variance Ratio (Batch 3), Detrended Fluctuation Analysis (DFA), Rolling Correlation (Batch 4), Spearman Rank Correlation and Kendall Tau-b (Batch 7), Ljung–Box and Jarque–Bera (Batch 9), KPSS, Distance Correlation, Mutual Information, one-lag Granger and Lead-Lag Cross-Correlation (Batch 10), Augmented Dickey-Fuller and ARCH-LM (Batch 12). The Lo-MacKinlay evaluator currently exposes a descriptive variance-ratio score only; it does not claim the heteroskedasticity-robust Z statistic or p-value.

All eleven Batch 3–7 formulas are registered as RISK_FILTER outputs. Their scores are bounded to [0,1] and are not calibrated risk limits. GARCH(1,1), EGARCH and GJR-GARCH use deterministic coarse-grid profile QMLEs; they are not full continuous maximum-likelihood optimizers and require walk-forward calibration. Batch 8 contains five RISK_FILTER evaluators and eight SIGNAL evaluators.

**Group 7 — 15 installed:** On-Balance Volume (OBV), Accumulation/Distribution Line, Chaikin Money Flow (CMF), Chaikin Oscillator, Money Flow Index (MFI), Force Index, Ease of Movement, Volume Oscillator, Amihud Illiquidity, Roll Spread Estimator, Corwin–Schultz Spread (Batch 8), Order Book Imbalance, Microprice, Order Book Bid-Ask Spread and Order Book Depth Liquidity (Batch 15).
**Group 7 — 5 additional installed (Batch 19):** Cumulative Volume Delta, VPIN, Kyle's Lambda, rolling VWAP and Volume Profile (POC/VAH/VAL) consume recent aggregate trades. AggTrade Count Imbalance is an extra helper and is excluded from the catalogue count. These are rolling-window diagnostics, not durable full-session history.
**Group 7 — 2 additional installed (Batch 21):** Best-Quote Order Flow Imbalance and Depth-to-Slippage Curve use recent timestamped depth snapshots. They are short-horizon diagnostics, not high-frequency event-stream or durable historical quote analytics.
Snapshot metrics do not replace durable historical OFI, effective/realized spread or full-session trade history.

## Batch 8 implementation notes — OHLCV volume and liquidity
- `close_to_close_historical_volatility_risk_filter` uses 30 log returns and annualises by the selected timeframe.
- `natr_volatility_risk_filter` exposes NATR separately from the pre-existing combined ATR/NATR evaluator.
- OBV, A/D Line and CMF use signed volume / money-flow volume; Chaikin Oscillator is EMA(3)-EMA(10) of the cumulative A/D line.
- MFI uses 14-period typical-price money flow; Force Index uses EMA(13) of price change × volume; Ease of Movement uses midpoint displacement × high-low / volume; Volume Oscillator uses EMA(5)-EMA(20).
- Amihud uses absolute log return / quote notional with a documented scale factor; Roll uses negative first-order covariance of price changes and returns unavailable when covariance is non-negative; Corwin–Schultz uses paired high-low ranges.
- Liquidity scores are bounded relative diagnostics, not calibrated transaction-cost forecasts. OHLCV cannot reproduce trade-level or historical order-book data. The Roll estimator may legitimately return unavailable on samples with non-negative serial covariance.
- Exact source registration count after Batch 8: 72/228 catalogue rows; 156 remain pending. Engine registry count: 92 including 20 legacy core evaluators.
- Batch 8 source commit `082a63fa6fe77db13dd0ca31ea690a854495391e`; tests/report/canvas integration commits follow on the same PR branch. Exact-head CI pending.

**Group 4 — 2 additional installed:** Block Bootstrap and Filtered Historical Simulation (Batch 9).
**Group 8 — 7 additional installed:** Parametric VaR, Historical Simulation VaR, Cornish–Fisher VaR, Monte Carlo VaR, CVaR / Expected Shortfall, EVT Peaks-over-Threshold (GPD), and Tail Ratio (Batch 9).

## Batch 9 implementation notes — return-distribution and tail risk
- Parametric, historical, Cornish–Fisher and Monte Carlo VaR, CVaR/Expected Shortfall and EVT-POT compute one-period or 24-bar tail loss estimates internally and expose a bounded relative safety score against a heuristic 3-sigma budget. They do not expose a monetary/notional VaR amount or a calibrated portfolio limit.
- Monte Carlo VaR and Block Bootstrap use deterministic seeded generators. Block Bootstrap samples contiguous 5-return blocks across 24-bar paths.
- EVT-POT uses a method-of-moments GPD approximation over losses above the empirical 90th percentile; it is not a maximum-likelihood fit and requires out-of-sample/threshold sensitivity checks.
- Ljung–Box and Jarque–Bera return relative diagnostic scores against fixed chi-square 5% reference values; they do not emit p-values. Tail Ratio scores symmetry of the 95th/5th percentile tails.
- Batch 9 adds 11 RISK_FILTER evaluators. These are research diagnostics, not calibrated risk limits, portfolio VaR or trade-size instructions.
- Exact catalogue coverage after Batch 9: 83/228; 145 remain pending. Default engine registry: 103 including 20 legacy core evaluators.

**Group 8 — 3 additional installed:** Sortino Ratio and Omega Ratio (both now consume strategy-level equity curves, Batch 11), plus Chandelier Exit (Batch 11).
**Group 8 — 4 additional installed:** Continuous Kelly (Thorp), Fractional Kelly (strategy EQ), Volatility Targeting, and ATR-Based Position Sizing (Batch 16). All are separate SIZING outputs and never directional alpha.
**Group 8 — 5 additional installed:** Maximum Drawdown, Average Drawdown, Calmar Ratio, Ulcer Index and Sharpe Ratio (Batch 17). All require a validated strategy-level equity curve; no underlying market price proxy is accepted. Downside Deviation, Gain-to-Pain and Upside Potential Ratio are additional research helpers, not rows in the supplied 228-entry catalogue.
**Group 8 — 4 additional installed:** Inverse-Volatility Portfolio Weight, Equal Risk Contribution / Risk Parity, Long-Only Minimum Variance Portfolio Weight and Long-Only Markowitz Mean-Variance Weight (Batch 18). These require a contiguous, exact timestamp-aligned multi-asset return panel and emit the current asset's research SIZING weight.
**Group 8 — 3 additional installed (Batch 22):** Paper Strategy Profit Factor, Paper Strategy Expectancy, and Paper Strategy Risk-of-Ruin Survival Score use closed simulated-paper trades and a verified strategy equity baseline.

**Group 8 — 5 additional installed (Batch 23):** Hierarchical Risk Parity and Beta-Adjusted Exposure use provenance-aligned multi-asset returns and benchmark beta; Discrete Kelly and Optimal f use closed paper trades; Probabilistic Sharpe Ratio uses the verified strategy equity curve. All remain research diagnostics/fractions with no order-path connection.

## Batch 10 implementation notes — dependence and stationarity
- KPSS uses a level-stationarity LM statistic with Bartlett/Newey–West long-run variance; the exposed score is relative to the 5% critical reference (0.463), not a p-value.
- Distance Correlation uses double-centred pairwise distance matrices over up to 100 aligned return observations; Mutual Information uses a 10-bin equal-width histogram and normalized MI. The latter has finite-sample/binning bias and needs sensitivity analysis.
- Granger is a one-lag nested OLS F diagnostic (benchmark lag added to own-lag model) against a fixed 3.84 reference; it is not a p-value or proof of causality. Lead-Lag searches cross-correlation over lags -5…+5 and returns a diversification score.
- Batch 10 adds five RISK_FILTER evaluators; scores are relative diagnostics, not inferential p-values.

## Batch 11 implementation notes — downside and performance
- Downside Deviation is a 60-return semideviation against target 0; Sortino and Upside Potential use that denominator. Omega uses gains/losses around target 0; Gain-to-Pain uses total returns / absolute losses, so the two are intentionally not treated as identical.
- Chandelier Exit uses the 22-bar high/low and the engine ATR with a 3×ATR trail; its output is a bounded distance-to-stop safety score, not an order price.
- Batch 11 adds five SIGNAL evaluators and one RISK_FILTER. Performance scores are bounded research outputs, not validated strategy edge or account position sizing.
- Exact catalogue coverage after Batch 11: 91/228; 137 remain pending. Default engine registry: 114 including 20 legacy core evaluators.

## Batch 12 implementation notes — stationarity and volatility clustering
- Augmented Dickey-Fuller uses a constant plus one lagged difference, estimates the lagged-level coefficient t-statistic via partial regression, and maps it against an approximate large-sample 5% critical reference (-2.86). It does not emit MacKinnon p-values or deterministic-trend variants.
- Engle ARCH-LM uses five lagged squared returns and the n×R² statistic against chi-square(5) 5% critical reference (11.07); output is a relative score, not a p-value.
- Both are RISK_FILTER outputs and require sufficient non-flat return history; calibration and lag selection remain explicit limitations.
- Exact catalogue coverage after Batch 12: 93/228; 135 remain pending. Default engine registry: 116 including 20 legacy core evaluators.

## Batch 13 implementation notes — pair cointegration
- Pair inputs are joined by exact candle openTime; duplicate timestamps, missing matches and insufficient history fail closed. No array-index alignment or synthetic benchmark values are used.
- Engle–Granger uses log-price OLS then a one-lag ADF residual statistic against an approximate two-series 5% reference (-3.34); no MacKinnon p-value is emitted.
- Pair Spread Z-Score emits a mean-reversion SIGNAL only when the residual ADF statistic crosses that approximate reference. OU Half-Life estimates AR(1) decay on the OLS residual and emits a relative half-life score only for 0<phi<1.
- These are research diagnostics, not proof of cointegration or a calibrated hedge ratio; multiple-testing, structural breaks, transaction costs and walk-forward validation remain required.
- Exact catalogue coverage after Batch 13: 96/228; 132 remain pending. Default engine registry: 119 including 20 legacy core evaluators.

## Batch 14 implementation notes — adaptive pair models
- Kalman Adaptive Pair Spread Signal initializes alpha/beta by OLS on the first 40 aligned log-price observations, then updates a two-state linear Kalman filter with small process noise and residual-derived observation variance. Output is a bounded mean-reversion SIGNAL, not a published hedge ratio.
- Rolling OLS Hedge-Ratio Stability computes four sequential 60-observation OLS slopes and maps their coefficient dispersion to a bounded RISK_FILTER. It is a stability diagnostic, not a portfolio sizing multiplier.
- Both require exact openTime alignment and sufficient pair history. They do not imply an executable hedge or prove cointegration.
- Exact catalogue coverage after Batch 14: 98/228; 130 remain pending. Default engine registry: 121 including 20 legacy core evaluators.

## Batch 15 implementation notes — order-book snapshot metrics
- Order Book Imbalance uses top-10 bid/ask notional depth; Microprice Deviation uses best bid/ask and displayed top-level quantities; Spread Risk uses top-of-book bps relative to configured max spread; Depth Liquidity uses top-10 notional relative to configured minimum liquidity.
- These formulas consume the current order-book/ticker snapshot only. They do not claim historical Order Flow Imbalance (OFI), CVD, VPIN, effective spread or trade classification; those require timestamped depth/trade streams.
- Batch 15 adds two SIGNAL and two RISK_FILTER evaluators. Missing, crossed, zero-quantity or malformed books fail closed.
- Exact catalogue coverage after Batch 15: 102/228; 126 remain pending. Default engine registry: 125 including 20 legacy core evaluators. Three additional research helpers in Batch 11 are not catalogue rows and are excluded from the coverage numerator.

## Batch 11 input-contract correction
- Sortino Ratio and Omega Ratio are catalogue rows requiring strategy-level EQ data. Their evaluators now read only the optional `equityCurve` contract (strictly increasing timestamps and positive equity); they return unavailable when only market OHLCV returns are supplied. No underlying-asset-return substitution is permitted.
- Downside Deviation, Gain-to-Pain and Upside Potential Ratio remain useful additional RET research helpers but are not entries in the supplied 228-row catalogue, so they are excluded from exact catalogue coverage.
- This correction changes exact coverage to 102/228 (126 pending) while the engine registry remains 125 (20 core + 105 batch evaluators).


## Batch 16 implementation notes — explicit position sizing
- Added a distinct `SIZING` role. It is normalized to [0,1], accumulated into `QuantSnapshot.sizingScore`, and kept outside `compositeAlphaScore`, directional signals and risk gates. No sizing output is sent to the paper executor or live order path.
- Continuous Kelly (Thorp) uses mean log return / return variance, capped by `kellyCap` (default 0.25). Fractional Kelly uses half-Kelly and requires the real strategy-level `equityCurve`; without EQ it returns unavailable.
- Volatility Targeting uses configurable `targetAnnualVolatility` (default 20%) divided by observed annualised volatility, capped by `kellyCap`. ATR-Based Position Sizing uses configurable `riskBudgetFraction` (default 1%) divided by ATR stop distance / price, capped by `kellyCap`.
- These are research fractions, not executable orders, account-specific allocations or validated optimal sizes. Live trading remains OFF.
- Exact catalogue coverage after Batch 16: 106/228; 122 remain pending. Default engine registry: 129 (20 core +109 batch evaluators), with 3 additional Batch 11 research helpers outside the catalogue.

**Group 8 — 4 additional installed:** Inverse-Volatility Portfolio Weight, Equal Risk Contribution / Risk Parity, Long-Only Minimum Variance Portfolio Weight, and Long-Only Markowitz Mean-Variance Weight (Batch 18). These require timestamp-aligned multi-asset return history and emit the current asset's separate SIZING weight.


**Group 7 — 4 additional installed:** Open Interest Delta, OI-to-Rolling-Volume Ratio, Global Long-Short Account Ratio and Raw Funding Rate (Batch 20). They require fresh derivatives snapshots; missing/stale data returns null.

## Required status semantics and guardrails

- Installed means an exact named evaluator is registered in `src/quant/quantEngine.ts` and covered by source tests. It does not imply browser release or deployment.
- Do not substitute OHLCV for TRADES, OPT, DERIV, OB, EQ or multi-asset inputs and claim the requested formula is complete.
- Keep SIGNAL, RISK_FILTER and SIZING separate. SIZING must not leak into directional alpha. RISK_FILTER gates risk and must not invent direction.
- Statistical estimators need numerical reference tests and calibration notes. Stochastic models need deterministic seeds. Invalid/missing data must return safe null/invalid states, not fabricated values.
- Live trading and withdrawals remain disabled.

## Complete catalogue (name | role | required data)

### 1. Trend & Momentum
Simple Moving Average (SMA) | SIGNAL | OHLCV
Exponential Moving Average (EMA) | SIGNAL | OHLCV
Weighted Moving Average (WMA) | SIGNAL | OHLCV
Double EMA (DEMA) | SIGNAL | OHLCV
Triple EMA (TEMA) | SIGNAL | OHLCV
Hull Moving Average (HMA) | SIGNAL | OHLCV
Kaufman Adaptive MA (KAMA) | SIGNAL | OHLCV
Volume-Weighted MA (VWMA) | SIGNAL | OHLCV
MACD | SIGNAL | OHLCV
Percentage Price Oscillator (PPO) | SIGNAL | OHLCV
ADX / Directional Movement Index (DMI) | RISK_FILTER | OHLCV
Aroon Indicator | SIGNAL | OHLCV
Parabolic SAR | SIGNAL | OHLCV
Supertrend | SIGNAL | OHLCV
Ichimoku Cloud | SIGNAL | OHLCV
Donchian Channel Breakout | SIGNAL | OHLCV
Keltner Channel Breakout | SIGNAL | OHLCV
Relative Strength Index (RSI, Wilder) | SIGNAL | OHLCV
Stochastic Oscillator | SIGNAL | OHLCV
Stochastic RSI | SIGNAL | OHLCV
Commodity Channel Index (CCI) | SIGNAL | OHLCV
Williams %R | SIGNAL | OHLCV
Rate of Change (ROC) | SIGNAL | OHLCV
TRIX | SIGNAL | OHLCV
Awesome Oscillator | SIGNAL | OHLCV
Vortex Indicator | SIGNAL | OHLCV
Coppock Curve | SIGNAL | OHLCV
Know Sure Thing (KST) | SIGNAL | OHLCV
Linear Regression Slope | SIGNAL | OHLCV
Kalman Filter Trend | SIGNAL | OHLCV
Time-Series Momentum (TSMOM) | SIGNAL | RET
Cross-Sectional Momentum | SIGNAL | RET (multi-aset)
Heikin-Ashi Trend | SIGNAL | OHLCV

### 2. Mean Reversion & Stat Arb / Pairs
Rolling Z-Score | SIGNAL | OHLCV
Bollinger Bands | SIGNAL | OHLCV
Bollinger %B | SIGNAL | OHLCV
Connors RSI | SIGNAL | OHLCV
Percentile Rank Reversion | SIGNAL | OHLCV
Ornstein-Uhlenbeck Half-Life | RISK_FILTER | PAIR
Spread Z-Score | SIGNAL | PAIR
OLS Hedge Ratio (Engle-Granger step 1) | SIZING | PAIR
Total Least Squares Hedge Ratio | SIZING | PAIR
Kalman Filter Dynamic Hedge Ratio | SIZING | PAIR
Johansen Basket Weights | SIZING | PAIR (multi-aset)
Distance Method (SSD) Pair Selection | SIGNAL | PAIR
Rolling Beta Hedge Ratio | SIZING | PAIR
Calendar Spread Z-Score | SIGNAL | PAIR (futures)
Cross-Exchange Spread Arbitrage | SIGNAL | PAIR
Triangular Arbitrage Loop | SIGNAL | PAIR
Perp-Spot Basis Z-Score | SIGNAL | DERIV
Funding Rate Z-Score | SIGNAL | DERIV
Cash-and-Carry Annualized Basis | SIGNAL | DERIV

### 3. Volatility & Realised Variance
Close-to-Close Historical Volatility | RISK_FILTER | RET
Parkinson Estimator | RISK_FILTER | OHLCV
Garman-Klass Estimator | RISK_FILTER | OHLCV
Rogers-Satchell Estimator | RISK_FILTER | OHLCV
Yang-Zhang Estimator | RISK_FILTER | OHLCV
Realized Variance (RV) | RISK_FILTER | TRADES
Realized Semivariance | RISK_FILTER | TRADES
Bipower Variation | RISK_FILTER | TRADES
Two-Scale Realized Variance (TSRV) | RISK_FILTER | TRADES
Realized Kernel | RISK_FILTER | TRADES
Barndorff-Nielsen-Shephard Jump Test | RISK_FILTER | TRADES
Average True Range (ATR) | RISK_FILTER | OHLCV
Normalized ATR (NATR) | RISK_FILTER | OHLCV
EWMA Volatility (RiskMetrics) | RISK_FILTER | RET
GARCH(1,1) | RISK_FILTER | RET
EGARCH | RISK_FILTER | RET
GJR-GARCH | RISK_FILTER | RET
HAR-RV | SIGNAL | RET
Volatility Cone | RISK_FILTER | RET
Vol-of-Vol | RISK_FILTER | RET
Variance Risk Premium (IV² − RV) | SIGNAL | OPT
Chaikin Volatility | RISK_FILTER | OHLCV
Bollinger Bandwidth | RISK_FILTER | OHLCV
Historical Vol Percentile Rank | RISK_FILTER | RET
Vol Regime Ratio (short/long) | RISK_FILTER | RET

### 4. Stochastic Processes, Jump/Diffusion & Monte Carlo
Geometric Brownian Motion (GBM) | SIGNAL | RET
Ornstein-Uhlenbeck Process (SDE) | SIGNAL | PAIR
Cox-Ingersoll-Ross (CIR) | SIGNAL | RET
Vasicek Model | SIGNAL | RET
Merton Jump-Diffusion | RISK_FILTER | RET
Kou Double-Exponential Jump-Diffusion | RISK_FILTER | RET
Heston Stochastic Volatility | SIGNAL | OPT
Bates (Heston + Jumps) | SIGNAL | OPT
SABR Model | SIGNAL | OPT
Variance Gamma Process | RISK_FILTER | RET
Hawkes Self-Exciting Process | SIGNAL | TRADES
Markov Regime Switching | RISK_FILTER | RET
Hidden Markov Model (HMM) Regime | RISK_FILTER | RET
Euler-Maruyama Discretization | SIGNAL | RET
Milstein Scheme | SIGNAL | RET
Monte Carlo Path Simulation | RISK_FILTER | RET
Antithetic Variates | RISK_FILTER | RET
Quasi-Monte Carlo (Sobol) | RISK_FILTER | RET
Block Bootstrap | RISK_FILTER | RET
Filtered Historical Simulation | RISK_FILTER | RET
Longstaff-Schwartz LSM | SIGNAL | OPT
Dupire Local Volatility | SIGNAL | OPT

### 5. Stationarity, Cointegration, Correlation & Dimensionality Reduction
Augmented Dickey-Fuller (ADF) | RISK_FILTER | RET / PAIR
KPSS Test | RISK_FILTER | RET / PAIR
Phillips-Perron Test | RISK_FILTER | RET / PAIR
Zivot-Andrews Test | RISK_FILTER | RET
Lo-MacKinlay Variance Ratio | RISK_FILTER | RET
Hurst Exponent (R/S) | RISK_FILTER | RET
Detrended Fluctuation Analysis (DFA) | RISK_FILTER | RET
Engle-Granger Cointegration Test | RISK_FILTER | PAIR
Johansen Trace Test | RISK_FILTER | PAIR (multi-aset)
Johansen Max-Eigenvalue Test | RISK_FILTER | PAIR (multi-aset)
Pearson Correlation | RISK_FILTER | RET
Spearman Rank Correlation | RISK_FILTER | RET
Kendall Tau | RISK_FILTER | RET
Rolling Correlation | RISK_FILTER | RET
DCC-GARCH | RISK_FILTER | RET (multi-aset)
Distance Correlation | RISK_FILTER | RET
Mutual Information | SIGNAL | RET
Granger Causality | SIGNAL | RET
Transfer Entropy | SIGNAL | RET
Lead-Lag Cross-Correlation | SIGNAL | RET
Ljung-Box Test | RISK_FILTER | RET
Jarque-Bera Test | RISK_FILTER | RET
Principal Component Analysis (PCA) | SIGNAL | RET (multi-aset)
Independent Component Analysis (ICA) | SIGNAL | RET (multi-aset)
Factor Analysis | SIGNAL | RET (multi-aset)
Ledoit-Wolf Shrinkage Covariance | RISK_FILTER | RET (multi-aset)
Marchenko-Pastur Denoising (RMT) | RISK_FILTER | RET (multi-aset)
Copula Tail Dependence | RISK_FILTER | RET
Dynamic Time Warping | SIGNAL | PAIR

### 6. Options Pricing & Greeks
Black-Scholes-Merton Price | SIGNAL | OPT
Black-76 (Futures Options) | SIGNAL | OPT
Bachelier (Normal) Model | SIGNAL | OPT
Cox-Ross-Rubinstein Binomial | SIGNAL | OPT
Barone-Adesi-Whaley | SIGNAL | OPT
Bjerksund-Stensland | SIGNAL | OPT
Implied Volatility Solver (Newton/Brent) | SIGNAL | OPT
Delta | RISK_FILTER | OPT
Gamma | RISK_FILTER | OPT
Vega | RISK_FILTER | OPT
Theta | RISK_FILTER | OPT
Rho | RISK_FILTER | OPT
Vanna | RISK_FILTER | OPT
Vomma (Volga) | RISK_FILTER | OPT
Charm | RISK_FILTER | OPT
Speed | RISK_FILTER | OPT
Zomma | RISK_FILTER | OPT
Color | RISK_FILTER | OPT
Lambda (Option Elasticity) | RISK_FILTER | OPT
SVI Vol Surface Fit | SIGNAL | OPT
25-Delta Risk Reversal | SIGNAL | OPT
25-Delta Butterfly | SIGNAL | OPT
IV Rank | SIGNAL | OPT
Put-Call Parity Deviation | SIGNAL | OPT
Gamma Exposure (GEX) | RISK_FILTER | OPT
Put/Call Ratio | SIGNAL | OPT
Max Pain | SIGNAL | OPT
Expected Move (Straddle) | RISK_FILTER | OPT
VIX-style Model-Free Variance | SIGNAL | OPT
Delta-Hedge Ratio | SIZING | OPT

### 7. Orderbook, Volume, Liquidity & Microstructure
VWAP | SIGNAL | TRADES / OHLCV
Anchored VWAP | SIGNAL | TRADES / OHLCV
TWAP | SIZING | OHLCV
On-Balance Volume (OBV) | SIGNAL | OHLCV
Accumulation/Distribution Line | SIGNAL | OHLCV
Chaikin Money Flow (CMF) | SIGNAL | OHLCV
Chaikin Oscillator | SIGNAL | OHLCV
Money Flow Index (MFI) | SIGNAL | OHLCV
Force Index | SIGNAL | OHLCV
Ease of Movement | SIGNAL | OHLCV
Volume Profile (POC/VAH/VAL) | SIGNAL | TRADES
Volume Oscillator | SIGNAL | OHLCV
Order Book Imbalance | SIGNAL | OB
Microprice | SIGNAL | OB
Order Flow Imbalance (OFI) | SIGNAL | OB
Cumulative Volume Delta (CVD) | SIGNAL | TRADES
VPIN | RISK_FILTER | TRADES
Kyle's Lambda | RISK_FILTER | TRADES
Amihud Illiquidity | RISK_FILTER | OHLCV
Roll Spread Estimator | RISK_FILTER | OHLCV
Corwin-Schultz Spread | RISK_FILTER | OHLCV
Effective / Realized Spread | RISK_FILTER | TRADES + OB
Lee-Ready Trade Classification | SIGNAL | TRADES + OB
Almgren-Chriss Market Impact | SIZING | TRADES
Square-Root Impact Law | SIZING | TRADES
Depth-to-Slippage Curve | SIZING | OB
Open Interest Delta | SIGNAL | DERIV
OI/Volume Ratio | SIGNAL | DERIV
Long/Short Account Ratio | SIGNAL | DERIV
Funding Rate (Raw) | SIGNAL | DERIV
Liquidation Cluster Estimate | RISK_FILTER | DERIV + OB

### 8. Risk, Drawdown & Position Sizing / Kelly
Maximum Drawdown (MDD) | RISK_FILTER | EQ
Average Drawdown | RISK_FILTER | EQ
Calmar Ratio | RISK_FILTER | EQ
Ulcer Index | RISK_FILTER | EQ
Sharpe Ratio | RISK_FILTER | EQ
Sortino Ratio | RISK_FILTER | EQ
Omega Ratio | RISK_FILTER | EQ
Information Ratio | RISK_FILTER | EQ
Parametric (Variance-Covariance) VaR | RISK_FILTER | RET
Historical Simulation VaR | RISK_FILTER | RET
Cornish-Fisher VaR | RISK_FILTER | RET
Monte Carlo VaR | RISK_FILTER | RET
CVaR / Expected Shortfall | RISK_FILTER | RET
EVT Peaks-over-Threshold (GPD) | RISK_FILTER | RET
Tail Ratio | RISK_FILTER | RET
Profit Factor | RISK_FILTER | EQ
Expectancy | RISK_FILTER | EQ
Risk of Ruin | RISK_FILTER | EQ
Deflated Sharpe Ratio | RISK_FILTER | EQ
Probabilistic Sharpe Ratio | RISK_FILTER | EQ
Probability of Backtest Overfitting (CSCV) | RISK_FILTER | EQ (multi-strategi)
Kelly Criterion (Discrete) | SIZING | EQ
Kelly Criterion (Continuous, Thorp) | SIZING | RET
Fractional Kelly | SIZING | EQ
Optimal f (Vince) | SIZING | EQ
Fixed Fractional Sizing | SIZING | EQ
Fixed Ratio Sizing (Ryan Jones) | SIZING | EQ
Volatility Targeting | SIZING | RET
ATR-Based Position Sizing | SIZING | OHLCV
Inverse-Volatility Weights | SIZING | RET (multi-aset)
Risk Parity (Equal Risk Contribution) | SIZING | RET (multi-aset)
Markowitz Mean-Variance | SIZING | RET (multi-aset)
Minimum Variance Portfolio | SIZING | RET (multi-aset)
Black-Litterman | SIZING | RET (multi-aset)
Hierarchical Risk Parity (HRP) | SIZING | RET (multi-aset)
CPPI | SIZING | EQ
Chandelier Exit | RISK_FILTER | OHLCV
Liquidation Distance (Margin) | RISK_FILTER | DERIV
Beta-Adjusted Exposure | SIZING | RET


## Batch 16 implementation notes — explicit position sizing
- Added the distinct `SIZING` role. It is normalized and aggregated into `sizingScore`, never into `compositeAlphaScore`, directional aggregation or the risk gate.
- Continuous Kelly/Thorp uses mean log return divided by return variance; Fractional Kelly applies half-Kelly to strategy `equityCurve` only; Volatility Targeting uses target annual volatility; ATR sizing converts the configured risk budget into a stop-distance fraction.
- All fractions are capped by `kellyCap` (default 0.25) and remain research suggestions, not order instructions. No order engine consumes them.
- Exact catalogue coverage after Batch 16: 106/228; 122 remain pending. Engine registry: 129 (20 core +109 batch evaluators).

## Batch 17 implementation notes — strategy-equity drawdown and performance
- Maximum Drawdown and Average Underwater Drawdown use peak-to-trough drawdowns from the strategy equity curve. Average Drawdown is the mean of underwater observations only.
- Ulcer Index is the root-mean-square percentage drawdown. Calmar uses CAGR / maximum drawdown and is withheld until at least 30 calendar days of equity history exist. Strategy Sharpe uses equity-curve log returns and observed mean sampling interval for annualisation.
- All five are bounded RISK_FILTER diagnostics. They require at least 31 strictly timestamp-increasing, positive equity points. Without strategy EQ, every formula returns unavailable; no underlying OHLCV proxy is allowed.
- The public BTC/ETH OHLCV fixture intentionally has no strategy EQ, so Batch 17 is registered but 0/5 are active on that fixture.
- Exact catalogue coverage after Batch 17: 111/228; 117 remain pending. Engine registry: 134 (20 core +114 batch evaluators). Capacity test: 581 (134 actual +447 synthetic capacity-only entries).


## Batch 21 implementation notes — short-horizon order-book history
- Added `order_flow_imbalance_signal` using the Cont/Kukanov/Stoikov best-bid/best-ask OFI update across consecutive depth snapshots.
- Added `depth_to_slippage_curve_risk_filter`, simulating buy and sell marketable orders at USD 1,000 / 5,000 / 10,000 notionals by walking the current 10-level depth; it fails closed if any side/size cannot be fully filled.
- The feeder retains at most 120 timestamped depth snapshots per symbol in memory. Poll interval is 20 seconds. Formula input requires at least 20 snapshots, strictly increasing timestamps, no gap above 60 seconds, and latest snapshot age no greater than 60 seconds (future tolerance 5 seconds).
- This is a low-frequency sampled OFI series, not a high-frequency event stream. Depth-to-slippage is a fixed-notional diagnostic, not an execution guarantee. Order-book history is not durable and resets on process restart.
- The public OHLCV-only fixture has no historical depth series, so Batch 21 is registered but 0/2 active on that fixture. Effective/realized spread and Lee-Ready still require quote snapshots synchronized to each trade.
- Exact catalogue coverage after Batch 21: 127/228; 101 remain pending. Registry: 151 (20 core +131 batch evaluators), with four helpers outside the catalogue. Capacity test: 598 (151 actual +447 synthetic capacity-only entries).


## Batch 22 implementation notes — closed paper-trade statistics
- Added `paper_profit_factor_risk_filter`, `paper_expectancy_risk_filter`, and `paper_risk_of_ruin_risk_filter`.
- The paper execution engine exposes a cloned, in-memory closed-trade history capped at 200 records. The Quant Formula Engine receives only simulated-paper outcomes plus the strategy equity curve; no exchange fills or live account history are substituted.
- Minimum 20 valid closed trades are required. Profit Factor is gross profit / gross loss mapped to a bounded quality score. Expectancy is mean PnL percent on margin mapped to a bounded quality score. Risk-of-Ruin uses a deterministic empirical bootstrap (1,000 paths × 100-trade horizon) with a 50% starting-equity ruin threshold; it returns survival probability, not raw ruin probability.
- Risk-of-Ruin additionally requires a positive starting point from the actual strategy equity curve. Missing trade history/equity or stale/malformed records returns null.
- Trade history is memory-only and resets on process restart. The public OHLCV-only fixture has no paper trades, so Batch 22 is registered but 0/3 active there.
- Exact catalogue coverage after Batch 22: 130/228; 98 remain pending. Registry: 154 (20 core +134 batch evaluators), with four helpers outside the catalogue. Capacity test: 601 (154 actual +447 synthetic capacity-only entries).

## Batch 23 implementation notes — hierarchical allocation, beta exposure and paper EQ statistics
- Added `hierarchical_risk_parity_sizing`, `beta_adjusted_exposure_sizing`, `discrete_kelly_sizing`, `optimal_f_sizing`, and `probabilistic_sharpe_ratio_risk_filter`.
- HRP reuses the batch-18 exact-openTime multi-asset return panel: correlation distance, deterministic single-linkage dendrogram, then dendrogram recursive bisection with inverse-variance cluster weights. It emits the current asset's SIZING weight; it is not a global optimum and ignores fees/regime drift.
- Beta-Adjusted Exposure uses the verified benchmark regression beta and emits `clamp(1/|beta|, 0, kellyCap)`; beta at/near zero fails closed. It is a research exposure fraction, not an executed hedge.
- Discrete Kelly (`f = p - (1-p)/b`) and Vince Optimal f (deterministic 0.01…1.00 compound-growth grid, largest loss as normaliser) consume only closed paper trades with at least 20 valid records; both are capped by `kellyCap` (default 0.25). No loss or no win is handled explicitly rather than fabricated.
- Probabilistic Sharpe Ratio uses at least 60 strategy-equity log returns, observed sampling interval for annualisation, and skew/kurtosis-adjusted normal CDF. It is a bounded diagnostic against a zero target Sharpe, not a p-value or calibrated edge.
- The public OHLCV-only fixture has no paper trades or strategy EQ, so Discrete Kelly, Optimal f and PSR are correctly null there; HRP and Beta Exposure are active on the aligned BTC/ETH public history.
- Exact catalogue coverage after Batch 23: 135/228; 93 remain pending. Registry: 159 (20 core +139 batch evaluators), with four helpers outside the catalogue. Capacity test: 606 (159 actual +447 synthetic capacity-only entries).

## Handoff instructions for AI agents

1. Read this catalogue before implementing Quant Trading formulas. Search existing TypeScript, Python research modules, tests and generated assets first.
2. Implement only PENDING entries. Record formula ID, source path, mathematical method, data adapter, tests and release status.
3. TRADES/OPT/DERIV/OB/EQ/multi-asset inputs must have real data contracts. Do not silently substitute OHLCV proxies.
4. Add numerical reference, boundary, malformed-input, finite-output and role-semantics tests. Seed stochastic methods. Statistical estimators need calibration notes.
5. Keep SIZING separate from directional alpha. Risk filters gate risk; they do not create direction.
6. After source validation, rebuild the browser bundle, test browser integration and update CI/PR/Hostless/LIVE statuses independently.
7. Live trading and withdrawals remain OFF. No V2 LIVE replacement without BOS approval.

## Handoff state

- Branch: feat/quant-formula-batch1
- PR #235: OPEN, READY FOR REVIEW, not merged.
- Latest source/test head is being validated by exact-head CI; see the coverage audit for current evidence.
- Hostless Build/LIVE: not verified.


## Batch 18 implementation notes — multi-asset portfolio weights
- Multi-asset inputs are intersected by exact candle openTime across the current symbol and peerCandles; duplicates, missing aligned history, fewer than 61 common prices or more than 10 assets fail closed. Current asset is kept at index zero in the portfolio result.
- Inverse Volatility uses normalized reciprocal sample volatility. Risk Parity uses an iterative equal-risk-contribution approximation on the sample covariance matrix. Minimum Variance and Markowitz use long-only simplex-projected gradient optimization; Markowitz uses configurable risk aversion (default 3).
- These are research weights, not order instructions, not short-enabled portfolios and not proof of globally optimal weights. Covariance conditioning, regime drift, fees and walk-forward validation remain required.
- SIZING outputs remain separate from directional alpha and risk filters. The aggregate `sizingScore`/HUD value is only a weighted model-average diagnostic across different sizing methods, not a valid single capital allocation; inspect each SIZING formula output separately.
- Exact catalogue coverage after Batch 18: 115/228; 113 remain pending. Default engine registry: 138 (20 core +118 batch evaluators), including 3 Batch 11 research helpers outside the catalogue.


## Batch 19 implementation notes — aggregate-trade data
- `BinanceFuturesFeeder` now polls public USDM Futures `/fapi/v1/aggTrades` once per 60 seconds per configured symbol (limit 1,000), validates id/time/price/quantity/taker-side flag, deduplicates by aggregate-trade ID, and keeps up to 2,000 recent prints in memory.
- `TradePrint.isBuyerMaker=true` means the buyer was maker and the aggressor was a seller. CVD/imbalance/VPIN use this taker-side classification.
- VPIN uses 50 volume buckets over the retained sample. Kyle's Lambda is a normalized regression diagnostic from aggregate-trade price changes and signed quantity; it is an approximation, not a full event-by-event order-flow model. VWAP and POC are rolling recent-aggTrade values, not full-session historical statistics.
- Trade history is in-memory and not persisted. It is not a substitute for a durable historical trade store; stale/missing/invalid streams fail closed.
- Exact catalogue coverage after Batch 19: 120/228; 108 remain pending. Default engine registry: 144 (20 core +124 batch evaluators), including 4 research helpers outside the catalogue (3 Batch 11 + AggTrade Count Imbalance).


## Batch 20 implementation notes — derivatives sentiment
- The read-only proxy allowlist now includes `/fapi/v1/fundingRate`, `/fapi/v1/openInterest`, and `/futures/data/globalLongShortAccountRatio`, with bounded symbols/periods/limits and no credential forwarding.
- Feeder polls funding history (up to 100), current open interest (sampled once per 60s) and global long-short account ratio (5m period, up to 100) for each configured symbol. These series are deduplicated by timestamp and retained in memory.
- Funding Raw and Funding Z-Score are contrarian signals; OI Delta requires at least two samples and price-direction confirmation; OI/Volume uses the rolling available base-volume window (not falsely labelled a complete 24h sample); Long/Short Account Ratio is a contrarian crowding signal.
- Derivatives snapshots older than five minutes fail closed. No derivative series is persisted yet; longer-horizon research requires durable storage/checkpointing.
- Exact catalogue coverage after Batch 20: 125/228; 103 remain pending. Default registry: 149 (20 core +129 batch evaluators), with 4 research helpers outside the catalogue.


## Batch 20 coverage confirmation
Exact catalogue coverage after Batch 20: 125/228; 103 remain pending. Default registry: 149 evaluators (20 core +129 batch). Four additional research helpers are outside the supplied catalogue: Downside Deviation, Gain-to-Pain, Upside Potential and AggTrade Count Imbalance.

## Batch 24 implementation notes — Vasicek and jump-diffusion models

- Added `vasicek_model_signal`: a discrete-time Vasicek/AR(1) mean-reverting model fitted to the observed log-return series. It requires at least 60 returns, a stable (0 < \\phi < 1) fit, strictly increasing equally spaced candle timestamps, and non-degenerate residual variance. The output is the bounded one-step conditional-return forecast divided by fitted residual volatility.
- Added `merton_jump_diffusion_risk_filter`: estimates the normal-jump component from robustly detected return outliers using a median-absolute-deviation threshold. It requires at least three detected jumps and reports the bounded diffusion share of total variance. It is a robust sample estimator, not a full maximum-likelihood calibration.
- Added `kou_double_exponential_jump_risk_filter`: estimates asymmetric positive/negative exponential jump-tail second moments from observed outliers. It requires at least six jumps and at least three on each side. It is an empirical tail-moment approximation, not a full Kou MLE.
- All three formulas use only the existing timestamped RET/OHLCV contract; irregular timestamps, malformed candles, insufficient samples, flat returns and non-finite estimates fail closed with null. The evaluator also rejects a non-finite evaluation clock and any candle whose openTime is later than `context.now`, preventing future-dated observations from entering the fit.
- These are research diagnostics only. Synthetic unit fixtures verify deterministic bounds and failure behavior; walk-forward/OOS calibration is still required before strategy promotion. No live orders or withdrawals are enabled.
- Exact catalogue coverage after Batch 31: **150/228**; **78 remain pending**. Registry: **174** (20 legacy core +154 batch evaluators), with four research helpers outside the catalogue.


## Batch 25 implementation notes — GBM and fixed-fractional sizing — 3 December 2026

- Added `geometric_brownian_motion_signal`: estimates per-bar log-return drift and sample variance from at least 60 strictly timestamped, equally spaced observations, applies the GBM log-drift correction (μ − σ²/2), and scales the forecast over the configured Monte Carlo horizon. Output is a bounded research signal, not evidence that crypto returns follow GBM.
- Added `fixed_fractional_sizing`: exposes the configured risk-budget fraction of strategy equity, capped by the configured Kelly ceiling. This is a risk-budget fraction, not a position notional, order, or capital instruction.
- Both reject invalid configuration; GBM also fails closed on insufficient, flat, malformed, irregular, future-dated and non-finite inputs. SIZING remains separate from directional alpha.
- Exact catalogue coverage after Batch 25: **140/228**; **88 remain**. Default registry: **165** (20 legacy core +144 batch evaluators), with four research helpers outside the catalogue.
- Research-only. Unit and fixture tests do not establish predictive edge; walk-forward/OOS, fee/slippage and regime validation remain required. Live trading and withdrawals remain OFF.


## Batch 26 implementation notes — trade-level realized volatility — 3 December 2026

- Added three distinct `RISK_FILTER` evaluators from the existing Binance aggregate-trade contract: `realized_variance_trade_risk_filter`, `realized_semivariance_trade_risk_filter`, and `bipower_variation_trade_risk_filter`.
- Realized variance is the sum of squared consecutive log trade-price returns. The bounded safety score is monotonic in realized variance; it is a rolling sample diagnostic, not annualized volatility.
- Realized semivariance uses the downside share of total realized variance and returns its complementary safety score. Bipower variation uses the Barndorff-Nielsen/Shephard estimator and returns the bounded diffusion share of realized variation.
- All require at least 61 recent trade prints / 60 returns, strictly increasing aggregate-trade IDs, nondecreasing timestamps, positive finite prices/quantities, and a latest print no older than 180 seconds (5-second future tolerance). Missing/stale/malformed trade history fails closed. No OHLCV proxy is used.
- Exact catalogue coverage after Batch 26: **143/228**; **85 remain**. Default registry: **167** (20 legacy core +147 batch evaluators), with four research helpers outside the catalogue.
- Public OHLCV-only fixture should correctly show these three as unavailable; active status requires actual aggTrade stream input. Research-only; live trading and withdrawals remain OFF.


## Batch 27 implementation notes — Information Ratio — 3 December 2026

- Added `information_ratio_risk_filter` using only a real strategy-level `equityCurve` and benchmark candle closes aligned on exact timestamps. It computes active log returns, sample tracking error, and annualized Information Ratio using the declared timeframe frequency; output is mapped monotonically to a bounded [0,1] risk-quality score.
- Requires at least 61 strategy-equity points / 60 active-return observations, positive finite equity and benchmark closes, strictly increasing equally spaced timestamps matching the timeframe, no future points, and nonzero tracking error. Missing/misaligned strategy equity fails closed; underlying asset returns are never substituted for strategy returns.
- Exact catalogue coverage after Batch 27: **144/228**; **84 remain**. Default registry: **168** (20 legacy core +148 batch evaluators), with four research helpers outside the catalogue.
- Public OHLCV-only fixture intentionally leaves Information Ratio unavailable because it contains no strategy equity ledger. This is correct BLOCKED_INPUT behavior.
- Research-only; active-return diagnostics need strategy-specific walk-forward/OOS history and cost treatment. Live trading and withdrawals remain OFF.


## Batch 28 implementation notes — Fixed Ratio Sizing — 3 December 2026

- Added `fixed_ratio_sizing` (SIZING) using the Ryan Jones progression: `N = floor((sqrt(1 + 8 * cumulativeProfit / Delta) - 1) / 2)`. It translates contract progression into a bounded equity-risk budget fraction using the configured base risk fraction and Kelly cap; it does not return notional size or submit orders.
- Added `fixedRatioDeltaUsd` to `EngineConfig`. Default is **0**, which intentionally disables the formula until BOS explicitly configures Delta. No arbitrary Delta is invented.
- Requires at least two positive, finite, strictly timestamp-increasing, non-future strategy-equity points. Missing equity, invalid Delta/config or malformed timestamps fail closed; non-positive cumulative profit returns zero sizing.
- Exact catalogue coverage after Batch 28: **145/228**; **83 remain**. Default registry: **169** (20 legacy core +149 batch evaluators), with four research helpers outside the catalogue.
- Research-only sizing diagnostic. It is not an executable contract count or capital instruction. Live trading and withdrawals remain OFF.


## Batch 29 implementation notes — Variance Gamma Process — 3 December 2026

- Added `variance_gamma_process_risk_filter` using a method-of-moments fit to at least 120 equally spaced log returns. The estimator uses excess kurtosis to infer `nu = excessKurtosis / 3`, solves the standardized skew relation for the shape parameter, then checks finite `sigma`, `theta` and drift estimates.
- The output is a bounded tail-risk quality score based on fitted VG tail burden (nu plus half the absolute sample skew). It is explicitly not a maximum-likelihood fit, p-value, probability, or price forecast.
- Requires positive variance, positive excess kurtosis above 0.05, feasible standardized skew, finite fitted parameters, strictly increasing equally spaced non-future candles, and at least 120 returns. Invalid/insufficient/light-tail/non-finite data fails closed.
- Exact catalogue coverage after Batch 29: **146/228**; **82 remain**. Default registry: **170** (20 legacy core +150 batch evaluators), with four research helpers outside the catalogue.
- Public fixture activation must be determined by the generated checksum-verified report; no active status is assumed. Live trading and withdrawals remain OFF.


## Batch 30 implementation notes — high-frequency realized volatility — 3 December 2026

- Added three distinct `RISK_FILTER` evaluators over the timestamped Binance aggregate-trade stream: `two_scale_realized_variance_risk_filter`, `realized_kernel_risk_filter`, and `bns_jump_test_risk_filter`.
- TSRV uses K-grid subsampling with a fine-scale noise correction and finite-sample adjustment. Realized Kernel uses a Bartlett kernel with bounded sqrt(n) bandwidth. BNS Jump Test uses RV, bipower variation and tripower quarticity; it returns a bounded no-jump safety score, not a p-value.
- All require at least 121 prints / 120 returns, strictly increasing aggTrade IDs, nondecreasing timestamps, positive finite prices/quantities, and latest print age <=180 seconds (5-second future tolerance). Missing/stale/malformed trade history fails closed; no OHLCV proxy.
- Exact catalogue coverage after Batch 30: **149/228**; **79 remain**. Default registry: **173** (20 legacy core +153 batch evaluators), with four research helpers outside the catalogue.
- Public OHLCV-only fixture must leave all Batch30 formulas unavailable because it has no aggregate trades. Research-only; live trading and withdrawals remain OFF.


## Batch 31 implementation notes — CPPI Sizing — 3 December 2026

- Added `cppi_sizing` (SIZING) using Constant Proportion Portfolio Insurance: risky allocation = multiplier × (current equity − floor) / current equity, bounded by the Kelly cap.
- Added explicit `cppiFloorFraction` and `cppiMultiplier` engine configuration. Both default to **0**, intentionally disabling CPPI until BOS sets deliberate parameters; no arbitrary floor or multiplier is invented.
- Requires at least two positive finite strategy-equity points with strictly increasing, non-future timestamps. Missing/malformed EQ or invalid parameters fail closed; equity at/below floor yields zero allocation.
- Exact catalogue coverage after Batch 31: **150/228**; **78 remain**. Default registry: **174** (20 legacy core +154 batch evaluators), with four research helpers outside the catalogue.
- Output is a research allocation fraction, not notional or an order. Live trading and withdrawals remain OFF.


## Batch 32 implementation notes — Transfer Entropy — 3 December 2026

- Added `transfer_entropy_directional_signal` (SIGNAL) using exact timestamp-aligned target and peer candle closes, converted to log returns. Requires at least 256 returns, strict increasing timestamps, exact timeframe spacing, positive finite closes and no future candles. No index-based joins or price proxies.
- Discretizes the complete return series into four equal-frequency bins with tied quantile edges collapsed; lagged and current states reuse the same thresholds.
- Estimates (TE(X\rightarrow Y)=I(Y_t;X_{t-1}\mid Y_{t-1})) in bits, then subtracts the mean of 24 deterministic circular-shift surrogates to reduce plug-in finite-sample bias. The bidirectional TE difference identifies the leading series; the latest return of that leader supplies a bounded [-1,1] directional heuristic.
- This is a research signal, not proof of causality, p-value, or predictive edge. Requires real peer return history. Missing/misaligned/irregular/flat/short/future data fails closed. OOS, multiple-testing and transaction-cost validation remain required.
- Target registry: **175** (20 legacy core +155 batch evaluators); exact catalogue coverage **151/228**, **77 remain**. Four research helpers remain outside the catalogue.
- Dedicated tests cover registration, synthetic peer-to-target information lead, independent/absent/short peer history, timestamp mismatch/gaps, future data, duplicate timestamps and flat series. Generated browser bundle/report and exact-head CI pending.


## Batch 33 implementation notes — Ledoit-Wolf and Copula Tail Dependence — 3 December 2026

- Added `ledoit_wolf_covariance_reliability_filter` (RISK_FILTER), a Ledoit-Wolf shrinkage-intensity estimator toward the scaled-identity target. It uses demeaned sample covariance, fourth cross-moments and the finite-sample beta/delta ratio; emits bounded `1 - shrinkage` as covariance reliability. Requires >=256 returns and at least three exactly aligned assets (target + two peers); zero-variance/missing/misaligned assets fail closed.
- Added `copula_tail_dependence_risk_filter` (RISK_FILTER), an empirical lower/upper 10% tail-dependence estimate with Jeffreys-smoothed joint probabilities. It emits one minus the mean worst-tail dependence across exactly aligned peers. Requires >=256 returns and at least one valid peer.
- Both use strictly increasing timeframe-spaced candles, positive finite closes, exact timestamp equality and no future observations. No index-based joins, price proxies or hidden feed assumptions.
- Target registry: **177** (20 legacy core +157 batch evaluators); exact catalogue coverage **153/228**, **75 remain**. Four helpers remain outside the catalogue.
- Dedicated tests cover role/registration, Ledoit-Wolf bounds and minimum assets, correlated-vs-independent copula tails, missing/short/flat/future/misaligned input. PR #263 merged to `develop` as `3c5d7ef1371c27270673d05ed878b02a0f888581`; exact-head CI passed (429/429 Node tests, strict TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, browser bundle and branch policy). Generated bundle/report synchronized (156,602 bytes). Public fixture shows 177 registered /133 active; Copula active, Ledoit-Wolf unavailable because only two aligned assets are present.


## Batch 34 implementation notes — PCA and Marchenko-Pastur — 3 December 2026

- Added `pca_market_factor_signal` (SIGNAL): exact-aligned multi-asset log returns are standardized; a symmetric Jacobi eigensolver extracts the leading correlation eigenvector; its sign is anchored to the target asset loading and the latest standardized PC shock is mapped to [-1,1]. Requires >=256 returns and >=3 assets.
- Added `marchenko_pastur_denoising_risk_filter` (RISK_FILTER): uses the same correlation eigenspectrum and the Marchenko-Pastur upper noise edge `(1+sqrt(p/n))²`; emits the fraction of total eigenvariance above that edge. Requires >=256 returns and >=3 assets.
- Both use exact timestamp equality, strictly increasing timeframe-spaced candles, positive finite closes and no future observations. Flat peer series are excluded; insufficient valid assets fail closed.
- Target registry: **179** (20 legacy core +159 batch evaluators); exact catalogue coverage **155/228**, **73 remain**. Four helpers remain outside the catalogue.
- Dedicated tests cover registration/roles, synthetic common-factor direction, common-vs-independent eigenvariance, and missing/short/flat/future/misaligned input. PR #265 merged to `develop` as `7a015e6242c95abce24999949d7776b04b40e41b`; exact-head CI passed (433/433 Node tests, strict TypeScript, Python offline tests, disposable PostgreSQL integration, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle). Generated browser bundle/report synchronized (160,570 bytes). Public fixture: 179 registered /133 active; both Batch34 formulas unavailable because only two assets are present and three are required.


## Batch 35 implementation notes — Hawkes Self-Exciting Process — 3 December 2026

- Added `hawkes_trade_flow_signal` (SIGNAL) from actual Binance aggregate-trade event times and buyer-maker/aggressor flags. Fits separate buy/sell exponential Hawkes processes by a coarse-grid profile-likelihood search over decay rate and branching ratio; baseline intensity is profiled by solving the likelihood score equation. Returns bounded terminal intensity imbalance.
- Explicitly a grid-based research estimator, not continuous MLE, p-value, causality proof or a validated alpha model. Requires >=200 fresh trades, >=30 per side, >=30s span, increasing aggregate IDs, nondecreasing timestamps, positive finite price/quantity, no >5s future events and latest trade <=180s old. No candle proxy; invalid/short/stale/one-sided inputs fail closed.
- PR #267 merged to `develop` as `729bdb5ea53fed70bb471bbe4a1c29efd88a865b`; exact-head `50a6f09269bcfa2c738ffb6ce7f2fad0b2dcada0`: 437/437 Node tests, TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Registry: **180** (20 core +160 batch evaluators); exact catalogue coverage **156/228**, **72 remain**; four helpers outside catalogue. Bundle/report synchronized (162,644 bytes). Public OHLCV fixture has 180 registered /133 active; Hawkes correctly null without aggTrades.


## Batch 36 implementation notes — Markov Regime Switching — 3 December 2026

- Added `markov_regime_switching_risk_filter` (RISK_FILTER): rolling 20-return realized-volatility series is divided into observed low/high regimes using its median; a first-order two-state transition matrix is estimated with Beta(1,1) smoothing; score is `1 - P(high-volatility next bar)`.
- Scope is explicit: observed-state Markov volatility regime model, not a latent Hamilton switching-AR model or HMM. HMM catalogue row remains pending. No directional alpha or calibrated tail-probability claim.
- Requires >=80 returns, exact timeframe-spaced candles, positive finite closes, no future data, >=8 transitions originating from each state and non-degenerate rolling volatility; otherwise null.
- PR #269 merged as `4b8988e885b4ffd937b5b46e327b92055d7cc1f3`; exact-head `ff71e924672053984721a8a4fd696b26a356e101`: 440/440 Node tests, strict TypeScript, Python, PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle PASS.
- Registry **181** (20 core +161 batch); exact catalogue coverage **157/228**, **71 remain**; four helpers outside catalogue. Bundle/report synchronized (164,430 bytes). Public fixture 181 registered /134 active; Batch36 raw score 0.0354609929 on this sample only.


## Batch 37 implementation notes — Hidden Markov Model volatility regime — 3 December 2026

- Added `hidden_markov_regime_risk_filter` (RISK_FILTER), a deterministic two-state Gaussian HMM over `log(|log-return| + epsilon)`. It uses quartile-seeded hard-EM state assignment, Gaussian emission estimates, Beta(1,1)-smoothed transition probabilities and a normalized log-space forward posterior to estimate next-bar high-volatility state mass.
- State identity is anchored by ordered emission centers (low/high volatility), so label switching does not alter interpretation. This is explicitly a hard-EM approximation, **not** Baum-Welch soft-EM or a full maximum-likelihood HMM; output is a bounded safety heuristic, not a calibrated probability or trading edge.
- Requires >=80 returns /81 candles, positive finite closes, strictly increasing timeframe-spaced timestamps, no future observations, >=10 observations in each latent state and >=8 outgoing transitions per state. Flat, short, malformed, irregular, future-dated or unidentifiable samples fail closed.
- PR #271 adds this as the distinct HMM catalogue row. On the PR branch, target exact coverage is **158/228** (70 remain) and registry **182** (20 core +162 batch evaluators), four helpers outside catalogue. Develop baseline before PR merge remains 157/228 /181 registry.
- Public BTC/ETH M5 report records HMM active on the historical sample; this is an in-sample regime diagnostic only, not OOS performance evidence. Live trading and withdrawals remain OFF.


## Batch 38 implementation notes — Cox-Ingersoll-Ross variance-state signal — 3 December 2026

- Added `cir_variance_state_signal` (SIGNAL) using non-overlapping five-return realized-variance states from exact timeframe-spaced OHLCV log returns.
- Fits the exact discrete CIR conditional-mean relation with inverse-current-variance weighted conditional-moment regression; estimates variance-of-variance from the CIR conditional residual-variance expression. It is a conditional-moment estimator, **not** continuous-time maximum likelihood.
- Forecast next variance scales the recent 20-return mean into a bounded signed signal, with confidence shrinkage from estimated variance-state uncertainty. Positive/negative signs represent recent price drift, not rising/falling volatility.
- Requires >=60 variance states /300 returns, positive finite closes, strictly increasing exact timeframe-spaced timestamps, no future observations, positive identifiable decay/long-run variance and finite non-degenerate conditional residual variance. Short, flat, irregular, malformed or unidentifiable samples fail closed.
- Batch38 exact-head `496fe1a144069683fc882245a9c72f2883ad0be1`: **446/446 Node tests**, strict TypeScript, Python offline tests, disposable PostgreSQL integration, Quant Scientific CI, Gitleaks, Trivy, source policy and browser bundle PASS.
- Current target coverage: **159/228**, **69 remain**. Registry **183** (20 core +163 batch), four helpers outside catalogue. Public fixture 183 registered /135 active; CIR is null on the checksum-verified BTC/ETH M5 sample because the CIR fit guards fail closed. This is expected, not an active signal or performance claim.
- Browser bundle synchronized (170,660 bytes; `quant-live.js?v=20261203-b38`). Live trading/orders/withdrawals and paid resources remain OFF; no main/Hostless deployment is claimed.


## Batch 40: Antithetic Variates expected drawdown — 4 December 2026

- Added antithetic_variates_drawdown_risk_filter (RISK_FILTER), using 1,024 antithetic pairs (2,048 total 24-bar Gaussian paths). Each Z path is paired with -Z; expected maximum peak-to-trough log drawdown is estimated from pair-averaged payoffs.
- Sample covariance between paired path payoffs is checked; the evaluator returns a score only when covariance is negative, the empirical condition for variance reduction versus independent paths at the same total path count. Otherwise unavailable.
- Distinct from Batch39 p95 path drawdown and existing one-period Monte Carlo VaR. Research heuristic only, not calibrated account risk or evidence of edge.
- Exact-head PR #282 (66eb643a1875d86a559507053c208793c3b7391e) passed 453/453 Node tests, strict TypeScript, Python offline, disposable PostgreSQL, Quant Scientific CI, Gitleaks, Trivy, branch policy and browser bundle. Merged as ee554123bd755636aad7b4db4b68ecdd10e4e52a.
- Bundle 174,866 bytes, cache quant-live.js?v=20261204-b40. Public BTC/ETH M5 fixture: 185 registered /137 active; Batch39 raw 0.2543125513 and Batch40 raw 0.6060726666 on this sample only.
- Exact catalogue coverage 161/228; 67 remain. Registry 185 (20 core +165 batch), four helpers outside catalogue. Sobol remains pending; do not count this batch as Sobol coverage.
- Live trading/orders/withdrawals and paid resources OFF; production main/Hostless unchanged/unverified.


### Batch 46 — DTW pair signal and Johansen basket sizing (9 December 2026)
- `dynamic_time_warping_pair_signal` (SIGNAL, PAIR): 80–250 exact timestamp-aligned closed candles, z-normalized log prices, Sakoe–Chiba constrained DTW, bounded terminal-residual z-score damped by path similarity; fail-closed on flat/short/duplicate/future/misaligned/partial data.
- `johansen_basket_weights_sizing` (SIZING, PAIR multi-asset): 3–5 aligned assets, 100–250 closed returns, rank-one generalized eigenproblem, L1-normalized absolute weights; not cointegration proof, p-value, capital allocation or directional alpha.
- Old competing branches #333 and #337 used the same Batch46 filename; this unified implementation preserves both distinct formulas. Coverage 170/228, 58 remain.


### Batch 47 — Kalman hedge ratio, distance selection, square-root impact (9 December 2026)
- `kalman_filter_dynamic_hedge_ratio_sizing` (SIZING, PAIR): scalar Kalman beta on aligned closed returns, bounded absolute hedge share; not an order size or directional alpha.
- `distance_method_pair_selection_signal` (SIGNAL, PAIR): z-normalized cumulative-return SSD ranking with a 20% separation gate; bounded divergence signal.
- `square_root_impact_law_sizing` (SIZING, TRADES): realized-volatility times square-root participation from fresh timestamped trades and closed-candle ADV; higher impact reduces the bounded sizing suggestion.
- All three fail closed on missing, stale, flat, duplicated, misaligned or malformed inputs. Coverage 173/228, 55 remain.


### Batch 48 — VWAP, Johansen trace, Almgren–Chriss (9 December 2026)
- `vwap_signal` (SIGNAL, OHLCV): bounded deviation of the last closed price from typical-price VWAP over 60 closed bars; no open candle, no proxy for missing trades.
- `johansen_trace_test_risk_filter` (RISK_FILTER, PAIR multi-asset): ridge-regularized rank-zero trace diagnostic on 3–5 aligned assets; not a p-value or full Johansen MLE.
- `almgren_chriss_market_impact_sizing` (SIZING, TRADES): temporary impact plus risk-aversion/horizon term from fresh timestamped trades and closed-candle ADV; never directional alpha.
- All three fail closed on missing, stale, flat, duplicate, misaligned or malformed inputs. Coverage 176/228, 52 remain.
