# Quant Trading Workspace

## Decision
Quant Trading is a first-class page inside the RADAR AI V2 dashboard at `/quant.html`. The dashboard is the operator's observability surface; research/runtime workers remain backend services and must not be implemented as browser-only trading logic.

## Initial delivery
- Adds a main-sidebar entry and a responsive Quant Trading workspace.
- Groups Research Lab, strategy registry, validation gates, paper simulation, risk controls, and process log in one place.
- Adds `GET /api/quant/status`, which reports repository source-file presence and explicitly reports runtime/worker/scheduler/event-stream/live-order/withdrawal state as OFF.
- The research-run button remains disabled until a backend job API, artifact persistence, and verified runtime exist.
- No secrets, private exchange-account reads, order submission, paper ledger activation, or money movement are introduced.

## Existing implementation boundaries
- Python research pipeline: `research/python/run_quant_pipeline.py` (manual research workflow exists; app runtime execution is not yet wired).
- TypeScript quant contracts and shadow/paper/risk modules: `src/quant/` (source modules are not evidence of an active paper runtime).
- Dashboard server: `server.js`; static UI assets are under `public/`.

## Next implementation slices
1. Build a backend Quant job runner with bounded concurrency, input validation, process timeout, cancellation, and sanitized logs.
2. Persist immutable run metadata and artifacts (source, symbol, interval, parameters, checksums, timestamps, metrics, validation verdict).
3. Expose read-only APIs for run history, progress events, reports, equity curves, signals, and rejection reasons.
4. Connect a shadow/paper runtime only after contract validation, risk-budget, idempotent audit ledger, reconciliation, persistence, and kill-switch tests pass.
5. Keep live execution disabled until separate explicit BOS approval, exchange permission review, operational monitoring, and end-to-end tests are complete.

## Acceptance criteria
- Page loads from the deployed RADAR AI V2 app and works on mobile.
- Status is sourced from the app server, never fabricated in the browser.
- Empty history is displayed as empty; no sample performance or synthetic "live" activity is shown as real.
- All actions are disabled until the corresponding backend capability is implemented and tested.
- Existing default Node.js runtime remains dependency-free; optional Python research dependencies remain isolated.

## Strategy and model integration — 30 Nov 2026
- The Strategy Registry now maps the existing research modules: causal M5 breakout, Engle–Granger/ADF pairs research, PCA cross-asset factors, OU/AR(1), Hawkes, fractional Kelly, BSM/IV/Greeks, and cost-aware strategy/backtest engines.
- The page includes a server-calculated theoretical BSM Greeks tool through `GET /api/quant/greeks`. Inputs are validated server-side; outputs label Theta per calendar day and Vega/Rho per one percentage-point change. The module explicitly labels values as theoretical, not exchange-observed.
- Market microstructure reference covers bid/ask, spread, depth, liquidity, volume, VWAP, slippage and market impact. This is a framework, not a live order-book feed.
- Research jobs remain disabled: no Python process runner, durable job/artifact store, event stream, paper ledger or execution runtime is introduced by this slice. Strategy catalog presence is not a validation verdict.
- No exchange private credentials, orders, transfers, withdrawals, scheduler or live trading are used.


## Formula Lab integration
- The dashboard's Formula Lab sends bounded JSON inputs to `POST /api/quant/models/calculate`; the server runs dependency-free calculators and returns timestamped research diagnostics.
- UI calculators: Pearson correlation, rolling z-score, PCA, realized/downside volatility (default crypto M5 annualization 105,120), time-series momentum, pairs OLS/hedge ratio/spread z-score, AR(1)/OU half-life, exponential Hawkes likelihood/branching ratio, fractional Kelly, European BSM price/Greeks/optional implied volatility, and raw Breeden–Litzenberger density.
- The API accepts at most 20 KB JSON, validates model-specific values, and labels every response `RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION`. Invalid inputs fail closed.
- Python-only Engle–Granger/ADF, full strategy/backtest and walk-forward remain source-level research capabilities; the page does not claim these are run by the Node server. OLS in Formula Lab is explicitly not a cointegration test.
- The formula API is a calculator only. It does not download market candles, persist experiment jobs, run workers, create paper positions, or submit orders. User-provided arrays are not market data provenance.
