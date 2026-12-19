# Independent QA record — Hambatan 2 — 16 December 2026

Reviewer: a **separate QA session** (`ses_d7fee4b44ffeJzVYChtBQzFhd0`), not the implementer. Method: read-only inspection of `origin/main` `55d2af78` and `origin/develop` `2a6a7506`; independent GitHub Actions inspection via `gh api`/`gh run view`; deterministic suites re-run from an isolated copy of `origin/main` (cargo 1.100.1, node 24.22.3). No files were modified by the reviewer.

Verdict: **PASS — 10/10 acceptance criteria substantiated by source and CI evidence.**

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | Connection succeeds from worker/deployment environment, not just local | PASS | CI `49503695313` 7/7 and `49520714620` 8/8 on `ubuntu-latest`; live tests reject localhost (`test/binance-futures-access.test.js:5-8,189-207`); deploy `49605079200` ACTIVE/verify_jwt=true. |
| 2 | klines, premiumIndex, exchangeInfo, ticker/24hr, bookTicker, depth valid | PASS | `rust/binance-futures/src/lib.rs:24-32` allowlist; `validate()` `:328-418`; BF-01 `:94-106`, BF-05 `:203-215`, BF-08 `:189-201`; CI `49520714620` 8/8. |
| 3 | Timestamp/freshness correct; stale/malformed/duplicate rejected | PASS | `lib.rs:310-316,328-361,362-418`; BF-03 `:137-155`, BF-07 `:108-120`; Rust unit `validation_rejects_duplicate_and_stale_klines` 6/6 locally. |
| 4 | Symbol filters readable and validated | PASS | `lib.rs:369-383` requires `PRICE_FILTER.tickSize` and `LOT_SIZE.stepSize` > 0; unit `exchange_info_requires_symbol_filters`; proxy test `:62-64`. |
| 5 | Retry/backoff/rate-limit never fabricates data; reasons logged | PASS | `lib.rs:423-432,540-592`; Edge `index.ts:11-37`; BF-02 `:122-135`; `server.js:172-193` 502 on upstream failure. |
| 6 | Proxy failure detected and recorded | PASS | `lib.rs:430-432,584-600`; BF-04 `:157-167`; Edge `QUANT_FUTURES_FETCH_FAIL`; `server.js:190-192` `QUANT_BINANCE_UNAVAILABLE`. |
| 7 | Tests do not depend on local-only access | PASS | Live tests opt-in via env and reject localhost; local re-run 12 tests / 10 pass / 0 fail / 2 skipped; `test.yml:59-62` deterministic on every PR/push. |
| 8 | No hardcoded URL/token/secret; config via env vars | PASS with caveat | Backend/Edge env-only (`lib.rs:51-77`, `futures-source.mts:26-34`, `index.ts:102-105`); deploy asserted no `fapi.binance.com` or order/withdraw path in function source. Caveat G4 below. |
| 9 | Rust primary new backend module; TS only Edge/dashboard | PASS | std-only Rust crate; TS confined to Edge/server; crate and live workflow byte-identical on main and develop. |
| 10 | No live trading/order/withdrawal/Kill Switch/autonomy/threshold change; Rp0 | PASS | No order/account endpoints in allowlists; `signal.js:76` safety flags false; diff `951435c9..527e36db` changed only URL source/retry; thresholds 0.65/0.6/1.8/0.015 unchanged. |

## QA corrections applied

- G1: run `49503241871` actually stopped before tests at `A valid https LIVE_PROBE_BASE is required` (PR-body marker parsing); documentation previously misattributed it to `VALIDATION_KLINE_TIMESTAMP_FUTURE`. Corrected in master context §281 and `docs/quant/binance-futures-access-20261215.md` by PR #442.
- G5: current counts are cargo 6/6 and 10 pass / 12 total with 2 live skips; corrected by PR #442.

## Residual — documented as non-blocking

- G2: no direct live **invocation** of the deployed Supabase Edge Quant Agent through the configured base was observed. Deploy ACTIVE + JWT + BF-06 contract test are the evidence; do not claim a live Edge request was executed.
- G3: Edge `parseTicker`/`parseOrderBook` validate schema but not per-message `time`/`E` freshness; the Rust primary client does enforce per-endpoint freshness.
- G4: `lib/quant-binance-proxy.js:9` contains a pre-existing public host constant `https://fapi.binance.com` for the dashboard upstream; it is not a secret, proxy URL, or Edge/backend config. Hambatan 2 backend and Edge are env-only.

## CI runs independently inspected

`49520714620` (8/8 live), `49503695313` (7/7 live), `49605079200` (deploy ACTIVE/verify_jwt=true, version `1797356410066`), `49503241871` (marker guard), `49869785404` (8/8 live on latest code).
