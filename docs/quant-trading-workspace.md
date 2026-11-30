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
