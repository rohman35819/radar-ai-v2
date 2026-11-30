# Options Greeks Engine — Quant Research Specification

Status: isolated theoretical calculator implemented on `feat/options-greeks-engine`; not yet merged, wired to live options data, exposed by an API, or used by trading signals.

## Purpose
Provide a reproducible Black-Scholes-Merton baseline for European vanilla option Greeks: Delta, Gamma, Theta, Vega and Rho. Keep theoretical/model-derived values explicitly separate from exchange-observed options-chain values.

## Inputs and conventions
- `spot`, `strike`: positive price units in the same quote currency.
- `timeToExpiryYears`: positive year fraction; caller owns the day-count convention.
- `volatility`: annualized implied or historical volatility as a decimal (e.g. 0.60 = 60%).
- `riskFreeRate`, `dividendYield`: annual continuously compounded decimal rates.
- `optionType`: `call` or `put`.
- European exercise assumption; no early exercise, discrete dividends, volatility smile/local-volatility, jumps, transaction costs or liquidity effects.

## Output conventions
- Delta: option-price change per one underlying-price unit.
- Gamma: Delta change per one underlying-price unit.
- Theta: annual value and calendar-day value (annual / 365).
- Vega: value per 1.00 volatility change and per one volatility percentage point (divide by 100).
- Rho: value per 1.00 rate change and per one rate percentage point (divide by 100).

## Quant integration sequence
1. Keep the pure calculator deterministic and dependency-free.
2. Add provider adapter for verified options-chain fields (contract, expiry, strike, side, mark/index price, implied volatility, timestamp, source).
3. Validate freshness, contract metadata, IV bounds, underlying/quote alignment and missing data; preserve per-field provenance.
4. Compare model Greeks against provider Greeks when available; report absolute/relative error and provider timestamp.
5. Build M5-aligned features only after timestamp-safe joins; never forward-fill stale options data across expiry or large gaps.
6. Run preregistered walk-forward/out-of-sample tests; evaluate incremental value over the current futures/spot baseline.
7. Keep all outputs research-only until independently validated. Do not use model Greeks as direct buy/sell triggers.

## Important market-data boundary
Current `lib/derivatives.js` reads Binance USDⓈ-M Futures funding, open interest, OI history and taker flow. Those are futures metrics, not options Greeks. A spot/futures symbol alone does not supply option strike, expiry or implied volatility. The calculator therefore marks outputs `theoretical_estimate` and `marketObserved: false`.

## Acceptance criteria for next phase
- Provider adapter has documented public endpoint/schema and free-tier/rate-limit review.
- Each observation carries source, observed timestamp, contract identity and missingness.
- Unit tests cover provider parsing, stale data, malformed payloads, expiry and symbol/underlying mismatch.
- Backtest joins are point-in-time safe and prevent look-ahead/survivorship leakage.
- Feature contribution is compared with a frozen baseline using preregistered hypotheses and minimum sample/trade requirements.
- No live order, paid service, secret, or production scheduler is introduced by this research task.
