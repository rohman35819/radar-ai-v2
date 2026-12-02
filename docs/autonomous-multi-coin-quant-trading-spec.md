# Autonomous Multi-Coin Quant Trading — Product & Architecture Specification

Status: **Approved product direction / implementation proposal**  
Decision date: 3 December 2026 (Asia/Jakarta)  
Owner: BOS  
Owning coordination: Chief Strategy Advisor → Direktur Utama → Divisi 03 (Market Intelligence/Quant), Divisi 06 (Agent Platform/Execution), Divisi 07 (Memory/Knowledge), Divisi 01 (Security), Divisi 05 (QA)

> This document records the intended behavior. It is not evidence that the scanner coverage, autonomous agents, scheduler, execution workers, paper trading, or live trading are implemented or active.

## 1. Product objective

Build RADAR AI's autonomous, opportunity-driven, multi-coin trading system. NEXUS is the supervisor/orchestrator and authorized trading executor. It continuously discovers and evaluates eligible markets, may open multiple independent positions across different symbols when every gate passes, and manages every open position independently.

The system must **trade when a valid opportunity exists and remain idle when none qualifies**. It must never manufacture trades to satisfy a quota, target number of orders, or a promise of profit per minute. A high number of candidates or signals is not proof of profitability.

## 2. BOS decisions captured

1. Parallel multi-coin operation: if 10 distinct coins independently pass all gates, NEXUS may submit up to 10 entries, subject to portfolio risk, available capital, exchange limits and infrastructure capacity.
2. Both LONG and SHORT are in scope. SHORT is permitted only through a supported, explicitly enabled margin/futures instrument; it is not simulated as a spot sell.
3. Opportunity-driven execution: no fixed order quota. No valid signal means no new order.
4. Continuous opportunity refresh: monitor and rescan continuously; target evaluation cadence is once per minute, with M5/M15 signal confirmation and execution on the next valid tradable tick after the signal is confirmed.
5. Ranking pipeline: broad eligible universe → Top 100 → Top 50 → Top 25 → Top 15 active watchlist. These are configurable selection stages, not promises that every stage always contains that many safe/tradable assets.
6. Dynamic eligibility: a coin that falls outside the active entry universe becomes ineligible for **new entries**. Its existing position remains under Position Manager until a valid exit condition, risk control, or emergency rule closes it.
7. Capital policy: adaptive allocation by opportunity quality and portfolio risk, with hard caps and a shared portfolio Risk Manager. Adaptive allocation never means unlimited exposure.
8. NEXUS is the supervisor and executor, while symbol/position workers may operate concurrently under one shared risk and capital control plane.

## 3. Market universe and discovery pipeline

### 3.1 Source coverage

The long-term target is broad coverage across supported CEX markets and DEX/on-chain token markets, including reputable aggregators and direct venue feeds. Each connector must declare its coverage, freshness, rate limits, supported instruments, symbol mapping, and provenance.

Do not claim "all coins" until source inventory, pagination, chain coverage, delisted/unsupported filtering, deduplication, and freshness monitoring prove that coverage. Start with verified public feeds already supported by the product; add sources one at a time after licensing/terms, rate-limit, reliability, security and free-tier/cost checks.

### 3.2 Ranking stages

- Universe normalization: canonical asset/market identity, venue, chain, quote currency, instrument type, trading status and source provenance.
- Eligibility filters: sufficient history, valid prices, minimum liquidity/depth, spread, volume quality, source freshness, venue status and tradability.
- Top 100: broad momentum/volume/liquidity candidate shortlist.
- Top 50: stronger technical, volatility, market-structure and quality checks.
- Top 25: deeper Quant evaluation, regime, correlation, event/manipulation and contract-risk checks as applicable.
- Top 15: active watchlist prioritized for final signal confirmation.
- Final decision: LONG, SHORT or NO TRADE for each candidate, independently.

Stage counts are upper bounds/targets. The pipeline may return fewer candidates, including zero, when data or risk gates fail. Rank score must be explainable and versioned; no score alone authorizes an order.

### 3.3 DEX-specific protections

Before any DEX entry, require chain/contract identity verification, pool liquidity and depth, executable quote/price impact, holder/concentration and deployer risk where reliable, token tax/transfer restrictions, honeypot/trading simulation where available, liquidity lock/ownership signals where verifiable, and route/slippage checks. Missing critical safety evidence means NO TRADE, not an assumed pass.

## 4. Signal and execution cadence

- Recompute market snapshots and ranking on a configurable cadence, initially targeting 60 seconds where provider limits permit.
- M5 and M15 strategies evaluate only correctly closed candles; never use an incomplete candle as a confirmed signal.
- Entry occurs after confirmation, at the next executable price/quote, with spread, slippage, fee and funding estimates included.
- A minute-level scan is not a requirement to trade every minute. The engine may remain idle for any length of time.
- A signal must expire when its data becomes stale, regime changes, ranking/eligibility is lost, expected edge disappears, or its configured time-to-live elapses.
- Avoid duplicate entries from repeated scans through signal identity, cooldown/re-entry rules and idempotency keys.

## 5. Parallel positions and portfolio control

Each position has its own lifecycle and state: venue/instrument, symbol, direction, entry, quantity, fees, funding, TP/SL, trailing stop, time stop, mark/last price, unrealized/realized PnL, signal provenance and exit reason.

The system may manage many symbols concurrently. It must not interpret this as unlimited orders or unlimited capital. A shared Risk Manager enforces:
- Maximum total exposure and margin utilization.
- Maximum risk per trade and per asset.
- Aggregate correlated/sector/chain exposure limits.
- Maximum simultaneous positions and order-rate limits derived from tested capacity and owner-approved configuration.
- Available balance, reserved margin, fees, slippage and funding buffers.
- Exchange precision, min-notional, lot/step/tick-size and margin constraints.
- Circuit breakers for stale data, API errors, abnormal spread/slippage, volatility spikes, repeated rejects and drawdown.
- A global pause/kill switch and per-symbol pause.

Default policy: one net position per symbol/account/instrument mode unless a tested hedge-mode configuration explicitly permits independent opposing positions. Do not unintentionally hedge or net out positions.

## 6. Position lifecycle and ranking changes

Ranking controls eligibility for new entries, not the forced liquidation of existing positions.

Example: if SOL is in Top 15 and a LONG is opened, then SOL falls to rank 18, NEXUS blocks new SOL entries but continues managing the existing LONG. Exit only under the position's TP, SL, trailing stop, time stop, invalidation, margin/risk or emergency rule.

Use ranking hysteresis/grace periods and signal invalidation rules to prevent rapid Top 15 boundary churn. Record each rank transition and why it changed.

## 7. LONG / SHORT rules

- LONG: supported spot or derivatives instrument, with position sizing and exits based on net expected return and risk.
- SHORT: only on a venue/instrument that supports short exposure and has been explicitly enabled and tested. Validate margin mode, leverage, borrow/funding costs, liquidation distance, reduce-only exit and account position mode.
- Leverage is OFF / 1x by default until a separate, explicitly approved risk policy exists.
- Never use withdrawal permission. Never request or store secrets in GitHub, browser code, logs or chat; use server-side secret storage only.
- Live order placement remains disabled until BOS explicitly approves production financial execution after testnet and safety acceptance.

## 8. NEXUS and Agent Platform responsibilities

- NEXUS Supervisor: orchestrates discovery, ranking, signal evaluation, portfolio allocation, position workers and exception handling.
- Market Data Workers: fetch, normalize, deduplicate and timestamp source data.
- Scanner/Ranking Workers: run the staged candidate pipeline and publish versioned ranked snapshots.
- Quant Signal Workers: compute validated features and direction/NO TRADE decisions.
- Position Workers: independently monitor and manage open positions.
- Execution Adapter: venue-specific order validation/submission/cancel/replace; never directly called by an untrusted client.
- Portfolio Risk Manager: single authority for capital reservation, aggregate exposure and order admission.
- PnL/Audit Service: calculate net PnL after fees/funding/slippage and append immutable order/decision events.
- Recovery/Reconciliation Worker: reconcile local state with venue orders/fills/positions after restart or disconnect; never blindly retry an ambiguous order.

All workers use durable tasks/leases, bounded retries, idempotency, audit events, least-privilege permissions, hard budget limits and kill-switch checks. A UI chat session or active browser tab is not a worker runtime.

## 9. PnL and performance reporting

Report gross and net PnL separately. Net PnL must include trading fees, spread, slippage, funding/borrow costs and other venue charges. Show realized PnL, unrealized PnL, drawdown, win/loss distribution, expectancy, profit factor, exposure, turnover, rejected orders and data-quality incidents.

Do not promise a positive PnL each minute, 60 profitable trades/hour, 100 or 1,000 opportunities/day, or a guaranteed win rate. Measure opportunities and realized results; optimize for risk-adjusted net performance, not activity volume.

## 10. Delivery roadmap and acceptance gates

### Stage A — research and data coverage
- Inventory current main/develop implementations and source coverage.
- Verify universe completeness limits, source provenance, freshness, rate limits and symbol normalization.
- Acceptance: reproducible coverage report; stale/missing data fails closed; ranking snapshots are deterministic and explainable.

### Stage B — ranking and signal qualification
- Implement configurable Top 100/50/25/15 filters and per-symbol LONG/SHORT/NO TRADE.
- Validate closed-candle behavior, no look-ahead leakage, signal expiry, out-of-sample/walk-forward results and multiple-testing controls.
- Acceptance: deterministic unit/integration tests, realistic fee/slippage/funding model, no signal from stale or incomplete data.

### Stage C — portfolio and paper execution
- Add portfolio-level risk reservation, concurrent position ledger, simulated fills, independent TP/SL/trailing/time exits, and ranking-drop behavior.
- Acceptance: multi-symbol concurrency tests; duplicate/retry/restart recovery tests; no overspending; net PnL reconciliation; 24-hour paper soak with zero unexplained state divergence.

### Stage D — testnet execution
- Add venue adapters only after API permission review, instrument constraints and testnet validation.
- Acceptance: LONG/SHORT testnet lifecycle, reduce-only closes, idempotent retries, reject handling, reconciliation, kill switch and audit review.

### Stage E — limited live pilot
- Separate explicit BOS authorization required. Begin with strict, small risk caps and no withdrawal permission.
- Acceptance: all security, operational, risk, recovery and monitoring gates pass; rollback/kill switch tested; owner approval recorded. No automatic scaling until evidence supports it.

### Stage F — scaling
- Increase scan throughput or reduce cadence (toward seconds) only after measured provider quotas, infrastructure capacity, latency, queue health and risk performance justify it.
- Acceptance: load tests, rate-limit compliance, no dropped/duplicated tasks, budget within approved Rp0/free-tier constraints unless BOS separately approves paid resources.

## 11. Current verified boundary (do not overstate)

Repository context as last verified from main documents:
- Quant Season 1 is a research-only/manual M5 workflow using public Binance market data; it is not a live trading engine.
- The Quant Canvas paper executor is marked paper-only; liveTrading=false.
- Main Exchange Hub Binance connectivity is an account-observation/read path; it is not proof of trade-enabled credentials or order execution.
- Agent Platform queue/worker/scheduler/runtime controls and persistent memory remain incomplete or gated in the recorded handoff. NEXUS chat being available does not prove an autonomous always-on executor.
- Binance API permission recorded in project docs is read-only. No private order placement, live trading, withdrawal or transfer is authorized or verified.
- No all-market CEX/DEX universe scanner, multi-coin live execution, 24/7 autonomous runtime, or per-minute profit stream is claimed active by this specification.

Before implementation, re-verify latest branch, PR, CI, deployment and actual code. Main and develop have materially diverged; never bulk-merge develop into main. Use an isolated, reviewable PR and preserve existing product behavior.

## 12. Ownership and immediate backlog

| Priority | Owner | Work item | Dependency / acceptance |
|---|---|---|---|
| P0 | Divisi 06 | Map Agent Platform queue, runtime controls, leases, worker and recovery gaps | Close schema/security/QA gates; remain OFF by default |
| P0 | Divisi 03 | Audit Quant Season 1 and define signal contract for M5/M15 | No look-ahead; provenance and OOS evidence |
| P0 | Divisi 01 | Threat model execution adapter, exchange secrets, DEX risks and permissions | Least privilege; no withdraw; production execution gated |
| P0 | Divisi 05 | Test plan for scanner, ranking, concurrency, paper ledger and recovery | Deterministic tests and failure injection |
| P1 | Divisi 07 | Define decision/signal/position memory provenance and retention | Scope/access/retention review; no raw secrets |
| P1 | Divisi 03 + 08 | Source coverage and zero-cost provider capability matrix | No paid activation or hidden overage |
| P1 | Divisi 06 | Design durable position manager and idempotent execution adapter | Paper/testnet first; no live orders |

Immediate next action: Direktur coordinates Divisi 03/06/01/05 to produce an implementation map against actual code and current PRs. Do not activate a worker, submit orders, enable live trading, or provision paid resources as part of this documentation task.
