# Quant Trading — Market Microstructure & Execution Context

Status: research specification; not a live execution module. Intended to complement the isolated theoretical Options Greeks engine on PR #204 and the existing spot/futures research pipeline.

## 1. Objective and boundary

Add a point-in-time-safe market context layer for M5 quantitative research. It describes directional regime, position intent, executable prices, liquidity, volatility and traded activity. It must not convert textbook definitions into unvalidated buy/sell rules.

All features are research-only until they pass preregistered walk-forward and out-of-sample validation. No paper ledger, worker, exchange private endpoint, live order, withdrawal, paid data source or production scheduler is introduced.

## 2. Trading language and position semantics

- **Bullish:** a directional market hypothesis that price is more likely to rise over a stated horizon. It is a regime/expectation label, not an order.
- **Bearish:** a directional hypothesis that price is more likely to fall over a stated horizon. It is not proof that a short position is available or safe.
- **Long:** exposure that benefits from an increase in the underlying price. Spot long generally requires buying/holding the asset.
- **Short:** exposure that benefits from a decrease in price. In crypto this may require a derivatives product, margin/borrow availability and liquidation-risk controls; do not assume spot shorting is available.
- Bullish/bearish are market views; long/short are portfolio positions. Keep the two fields separate in every signal and report.

Required fields: `market_bias` (bullish/bearish/neutral/unknown), `position_intent` (long/short/flat/none), `horizon`, `confidence`, `evidence`, `invalidated_at`. Never infer position intent solely from a bias label.

## 3. Executable market microstructure

For each symbol and observation time, capture:

- **Best bid:** highest displayed price buyers currently quote.
- **Best ask:** lowest displayed price sellers currently quote.
- **Absolute spread:** ask - bid.
- **Mid price:** (bid + ask) / 2.
- **Relative spread (bps):** ((ask - bid) / mid) × 10,000.
- **Depth:** cumulative bid/ask quantity and notional within explicit basis-point bands from mid (e.g. 5/10/25 bps), when source supports it.
- **Volume:** traded base and quote quantity over a named interval; distinguish exchange-reported volume from estimated volume.
- **Liquidity:** execution capacity inferred from spread, depth, turnover and observed impact—not volume alone.
- **Volatility:** realized variability over an explicit lookback and sampling interval. Keep realized volatility separate from implied volatility.
- **Market order:** immediate execution against available book liquidity. Expected fill price is not guaranteed; estimate VWAP and slippage from depth where possible.

A narrow spread alone does not prove deep liquidity. High volume alone does not prove low market impact. A single top-of-book quote is insufficient for sizing an order.

## 4. Candidate features for M5 research

Every feature must include source, exchange/market, symbol, interval, observed timestamp, ingestion timestamp, units, missingness and quality status.

1. `mid_return_1`: log return of consecutive mid prices.
2. `relative_spread_bps`: normalized best bid/ask spread.
3. `orderbook_imbalance_k`: (bid depth - ask depth) / (bid depth + ask depth), computed at a fixed depth band k; null if denominator is zero.
4. `depth_imbalance_k`: same ratio on quote-notional depth, separate from base quantity.
5. `estimated_market_impact_bps`: simulated VWAP deviation for a fixed notional; label as estimate, not actual fill.
6. `realized_volatility_n`: sample standard deviation of log returns over a fixed rolling window, with annualization convention explicitly stated (M5 bars/year if annualized).
7. `volume_zscore_n`: rolling standardized quote volume; guard zero variance and incomplete windows.
8. `turnover`: quote notional traded / reference market capitalization only if both inputs are valid and timestamp aligned; otherwise omit.
9. `taker_flow_imbalance`: (taker buy quote volume - taker sell quote volume) / total taker quote volume, with source semantics documented.
10. `funding_rate` and `open_interest_change`: derivatives context only; never relabel these as spot order-book liquidity or option Greeks.

### Statistical definitions

Log return:
`r_t = ln(P_t / P_{t-1})`

Sample standard deviation:
`s = sqrt(sum((r_i - mean(r))^2) / (n - 1))`

Use the sample denominator (n-1) when describing sample standard deviation. Do not mix it silently with population standard deviation (n). For a rolling feature, define minimum observations and warm-up behavior. For M5 annualization, state the assumed number of valid bars/year and do not compare annualized values computed under different calendars.

## 5. Market-order execution model (research only)

A simulated market buy consumes ask levels; a simulated market sell consumes bid levels. Walk the book until requested notional/quantity is filled or available depth is exhausted.

Report:
- requested size and unit;
- filled quantity and unfilled remainder;
- simulated VWAP;
- mid-to-VWAP slippage in bps;
- fees assumption, timestamp and book age;
- whether the book was complete enough for the requested size.

If book depth is unavailable or stale, return `not_estimable`; never silently substitute last price or best bid/ask as a guaranteed fill. Backtests must model taker fees, spread crossing, slippage, funding (for perpetuals), latency and partial/no-fill conditions. Do not assume a market order executes at candle close.

## 6. Volatility and risk context

- Calculate realized volatility from timestamped returns; expose lookback, estimator, annualization and missing-bar policy.
- Separate volatility level from volatility change/regime.
- Use volatility for position-risk normalization and stop-distance research only after validation; do not increase leverage automatically.
- Stress test spread widening, depth collapse, gaps, exchange outages and extreme candles.
- Include tail-risk/drawdown and liquidation-distance constraints for derivatives simulations.

## 7. Integration with Options Greeks

Theoretical Black-Scholes-Merton Greeks on PR #204 remain model-derived, not observed options-market data. Keep separate namespaces:
- `options_greeks_theoretical`: BSM outputs with assumptions and `marketObserved=false`.
- `options_greeks_observed`: only provider-reported Greeks with contract, source and timestamp.
- `spot_microstructure` / `futures_microstructure`: bid/ask, depth, volume, spread and execution estimates from the respective market.

Do not infer option liquidity from underlying spot/futures volume. Do not treat funding/open interest as Delta/Gamma/Theta/Vega/Rho. M5 joins must be point-in-time safe; stale option-chain observations must not be forward-filled across expiry or large gaps.

## 8. Data quality and anti-leakage rules

- Store exchange event time and local receive time separately; reject negative age and define a maximum age per feature.
- Align features to the decision timestamp using only information available then. No future candle close, future book snapshot or revised data.
- Deduplicate by source + market + symbol + event timestamp + sequence/update ID where available.
- Detect crossed/locked books, zero/negative prices, inverted bid/ask, missing levels, sequence gaps and implausible jumps.
- Preserve raw-source provenance and transformation version; never overwrite source observations with derived values.
- Use explicit null/reason codes; missing data is not zero.
- Keep spot, linear perpetual and inverse contracts distinct.

## 9. Preregistered validation plan

Stage A — data contract tests:
- bid < ask for a normal uncrossed snapshot; crossed/locked cases flagged rather than silently repaired;
- spread, mid, imbalance and VWAP calculations match hand-computed fixtures;
- depth exhaustion and partial fill are represented correctly;
- stale, out-of-order, duplicate and missing snapshots are rejected/flagged;
- log return and sample standard deviation match reference calculations;
- no look-ahead in M5 candle/book alignment.

Stage B — feature value:
- Freeze a baseline strategy and `validation-v1` criteria before observing results.
- Add one feature family at a time (spread/depth; then imbalance; then volatility/volume).
- Compare net expectancy, trade count, profit factor, drawdown, turnover, exposure, walk-forward folds and costs against baseline and no-trade.
- Use non-overlapping holdouts and minimum trade/sample requirements; report all assets and failed runs.
- Do not grid-search repeatedly on the same window or loosen criteria after results.

Stage C — promotion:
- Promote only if incremental value survives costs, out-of-sample and majority-positive walk-forward checks.
- Research feature success does not authorize paper ledger, worker, exchange permission change or live trading; each remains a separate approval gate.

## 10. Acceptance criteria

- A documented, genuinely free public source and rate-limit/retention review exists before any adapter is added.
- Typed/validated feature schema includes provenance, event/receive timestamps, units, missingness and freshness.
- Pure calculations are deterministic and covered by fixture tests.
- Execution simulator supports depth-walk VWAP, fees, slippage and partial fills.
- Point-in-time M5 join tests prove no look-ahead.
- Feature family is preregistered and compared to a frozen baseline on independent windows.
- Research-only boundary is visible in code/docs; no signal or order wiring by this specification.

## 11. Implementation order and ownership

1. Divisi 04 / Quant Research: approve feature definitions, hypothesis registry and frozen baseline.
2. Divisi 03 / Exchange & Trading: validate exchange book semantics, market types, source limits and execution assumptions.
3. Divisi 01: review timestamp integrity, data validation and permission boundaries.
4. Divisi 05: own fixtures, anti-leakage tests and independent report verification.
5. Divisi 06: only later orchestrate bounded research tasks; no autonomous trading.
6. Divisi 07: preserve approved feature definitions, provenance and experiment decisions.

No new paid resource or dependency is required by this specification.

## 12. quote-at-trade pairing adapter (research contract, 3 December 2026)

- `src/quant/quote-at-trade.ts` implements a pure join between aggTrade prints and best bid/ask quotes. It requires an exchange event time (`E`) on each quote and an exchange event time (`T`) on each trade; local receive time is never used as the join key.
- Each observation must carry symbol, source and a non-empty `provenanceRef`. The adapter rejects crossed/locked books (`ask <= bid`), non-finite or non-positive prices, missing provenance, non-increasing duplicate quote times, duplicate trade IDs, invalid/future trades and trades without a strictly preceding quote. Missing values return explicit rejection reasons, never zero spreads.
- Pairing uses only `quote.exchangeTime <= trade.timestamp`. The maximum quote age defaults to 60 s and the future-trade tolerance to 5 s. Effective spread is `2 * |trade price - midpoint|`, signed by aggressor (`isBuyerMaker=false` → BUY, `true` → SELL). Realized spread uses a later quote within a bounded 60 s window; without a verified later quote it stays `null` and is never forward-filled.
- Deterministic synthetic fixtures in `test/quote-at-trade.test.js` verify hand-computed spreads, precedence/no-look-ahead, stale/future/duplicate handling and the null-realized case. They are labelled synthetic and are not presented as a real exchange capture.
- Current blocker: the live feeder still stores book snapshots with local receive time and does not persist historical, provenance-checked quote streams. `/fapi/v1/time` is not in the Binance proxy allowlist, so an exchange clock offset is also unverified. Therefore Effective/Realized Spread remain **blocked** as production formula inputs; this adapter is an interface plus tested logic only, with no order path and no live-trading wiring.