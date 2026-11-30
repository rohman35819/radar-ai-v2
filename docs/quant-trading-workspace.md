# Quant Trading Workspace

## Release scope — 30 November 2026

The Quant Trading page is published as a first-class RADAR AI V2 workspace at `/quant.html` and linked from the main sidebar.

### Research registry

The read-only `GET /api/quant/status` endpoint reports source presence for:
- M5 single-asset research pipeline.
- Pair Trading / statistical arbitrage (Pearson return correlation, ADF integration-order diagnostics, Engle–Granger/MacKinnon cointegration, OLS hedge ratio, residual diagnostics, exact discrete AR(1) half-life and rolling spread z-score).
- Volatility/regime diagnostics.
- PCA market-factor analysis.

The page also lists advanced formula and options/Greeks research capabilities as research-only. A dependency-free theoretical BSM calculator is exposed through the validated read-only `GET /api/quant/greeks` endpoint; outputs are explicitly marked theoretical and not exchange-observed. A source-presence flag is not proof that a job ran or that a strategy is profitable.

### Safety boundaries

- Research job execution, app runtime, artifact persistence, worker, scheduler and event stream remain OFF.
- Research-run button remains disabled.
- Paper ledger, live orders, transfers and withdrawals remain OFF.
- No private exchange API is called by this workspace.
- No paid infrastructure is introduced.

### Next implementation stage

Build a bounded backend research-job API and artifact store; add queued/running/succeeded/failed/cancelled states, timeouts, concurrency limits, allowlisted pipeline IDs, provenance and audit events. Connect the page to job status and artifacts only after tests cover validation, authorization, restart/retry and failure behavior. Scheduler/worker automation is a later stage after manual runs are reliable.
