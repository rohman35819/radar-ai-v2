# Binance USD-M Futures access from the RADAR AI V2 environment — 15 December 2026

Branch: `feat/binance-futures-access-20261215` from `develop` `c3b55555`.
Lead division: Division 03 Exchange & Trading Systems (read-only market data);
supporting Division 05 QA via self-review under the active temporary override.
No manual divisional review. Rp0 throughout.

## 1. Audit — why `fapi.binance.com` fails

Measured from the RADAR AI V2 working environment (same runtime used to drive the
Quant/paper tooling), 15 Dec 2026:

| Host | DNS A record | TCP/HTTPS result |
|---|---|---|
| `fapi.binance.com` | `115.178.182.58` | connect timeout, HTTP 000 after 20 s |
| `api.binance.com` | `115.178.182.58` | connect timeout |
| `fstream.binance.com` | `115.178.182.58` | connect timeout |
| `dapi.binance.com` | `115.178.182.58` | connect timeout |
| `data-api.binance.vision` | 6 AWS addresses | HTTP 200, connect 0.15 s |
| `data.binance.vision` | AWS | HTTP 200 (public historical archive) |

Conclusion: DNS resolves normally, but the whole `*.binance.com` API family is
mapped to a single non-responsive address and TCP connect never completes. This
is a network egress allowlist/restriction of the environment, not TLS, DNS, a
wrong HTTP path or a Binance outage. `testnet.binancefuture.com` resolves to
different addresses but was not used (no testnet credentials or orders).

The Quant Agent also hardcoded `https://fapi.binance.com/fapi/v1`, so even a
correctly configured runtime had no way to select an allowed route.

## 2. Chosen connection path and why it is safe

The repository already operates a **read-only allowlisted public Futures proxy**
at `GET /api/quant/binance` on the RADAR AI V2 Hostless server. It forwards only
a fixed set of public USDM endpoints, a fixed symbol set, bounded limits and no
headers/credentials. Verified live from this environment (the fetch itself is
performed by the deployed server, not by the local machine):

- `/fapi/v1/klines` → HTTP 200, 2 fresh closed BTCUSDT 5m candles
- `/fapi/v1/ticker/bookTicker` → HTTP 200, bid/ask + `time`
- `/fapi/v1/depth` → HTTP 200, `E`/`T` + bid/ask levels
- `/fapi/v1/premiumIndex`, `/fapi/v1/exchangeInfo`, `/fapi/v1/ticker/24hr`,
  `/fapi/v1/ticker/price` → HTTP 400 `INVALID_QUANT_BINANCE_PATH`
  (the deployed Hostless build predates the new allowlist entries in this PR)

No anonymous proxy, third-party relay or paid service is used. The base URL is
read exclusively from `RADAR_BINANCE_FUTURES_BASE`; no host, token or secret is
written into source, tests, logs or documentation. `RADAR_BINANCE_FUTURES_MODE`
selects `proxy` (default) or `direct`; `direct` also requires an explicit base
URL, so there is no silent fallback to a hardcoded exchange host.

## 3. Changes

- `rust/binance-futures/` — new std-only Rust backend client (no crates, no
  credentials): env-configured URL construction; allowlisted endpoints and
  params; bounded retry (default 2) with capped exponential backoff; HTTP 429
  and 5xx handling; 3 s connect / 10 s per-attempt timeout (configurable and
  capped); std HTTP/1.1 reader for local/CI endpoints and system `curl` for
  HTTPS; strict JSON parsing; freshness, duplicate, ordering and symbol-filter
  validation; reason-code logging with no URL or secret; `health` command.
- `lib/quant-binance-proxy.js` — allowlist extended with `/fapi/v1/premiumIndex`
  (mark price), `/fapi/v1/exchangeInfo` (symbol filters), `/fapi/v1/ticker/24hr`
  and `/fapi/v1/ticker/price`. Existing endpoint/symbol/limit guards preserved.
- `supabase/functions/nexus-quant-agent/quant/futures-source.mts` — new Edge
  helper: env-only base URL, fail-closed configuration, allowlisted URL builder.
- `supabase/functions/nexus-quant-agent/index.ts` — removed the hardcoded
  `fapi.binance.com` base; all six public requests now go through the helper.
  `fetchJson` gained bounded retry, capped backoff, 429/5xx logging by reason
  code and empty-response rejection.
- `.github/workflows/test.yml` — Rust unit tests, deterministic proxy
  integration, and an optional live probe driven by repository variables (no
  URL in workflow code).
- Tests: `test/binance-futures-access.test.js` BF-01…BF-06 and extended
  `test/quant-binance-proxy.test.js`.

## 4. Validation evidence

Local: `cargo test --offline` 6/6; `node --test` proxy + access 10 pass / 0 fail
with 2 live tests cleanly skipped without env. Deterministic cases prove success on all six
endpoints, 429-then-200 retry without fabricated data, and rejection of
malformed / stale / duplicate payloads with explicit reason codes.

Integration: PR #422 merged to `develop` as squash commit
`a924610ccc5bf6dfea1e3fff8d1cc31f8fcfb9f8` from exact head
`e028a5916391daa8def414702ec8c17a2245a1ca`. Exact-head CI: tests 49420146897
(816/816), security 49420147530, Rust parity 49420147429, bundle 49420106012 —
all SUCCESS. Post-merge develop runs 49420417111 / 49420417373 / 49420417077
SUCCESS. No Hostless deploy, migration apply, Hostless/LIVE claim, order or
withdrawal followed from the merge.

Live from the deployed worker proxy with
`RADAR_BINANCE_FUTURES_LIVE=1 RADAR_BINANCE_FUTURES_BASE=<configured base>`:
BF-01…BF-05 all pass (5/5). The Rust client fetched real BTCUSDT klines,
bookTicker and depth through the Hostless proxy; timestamps from the live
responses were within the configured freshness window and the payloads passed
symbol/schema/ordering validation. Mark price and exchangeInfo are already
covered by deterministic tests but remain HTTP 400 live until the updated
allowlist is deployed.

The first GitHub Actions live attempt (`49503241871`) stopped before any test at
the workflow guard `A valid https LIVE_PROBE_BASE is required` (PR-body marker
parsing), not at a market-data assertion. A subsequent non-local live run exposed
a real validator gap: a returned row can be the still-open candle whose
`closeTime` is ahead of the runner clock, producing
`VALIDATION_KLINE_TIMESTAMP_FUTURE`. Accepting it would violate the
closed-candle-only rule. Fix: the Rust validator excludes rows with
`closeTime >= now` and requires at least one closed bar
(`KLINE_NO_CLOSED_CANDLES` otherwise); regression BF-07 and a Rust unit test
cover both cases. The first successful live CI run is `49503695313`: **7/7 pass**
(BF-01…BF-07) from the GitHub Actions runner, including real klines/bookTicker/
depth through the deployed proxy. PR #424 merged to `develop` as
`b14e7ac2de2e8ef41fd3fe44975a8582dba75dc0`. The base URL was supplied only by a
`LIVE_PROBE_BASE=` marker in the PR body; no URL is stored in workflow code.

## 5. Cost and boundaries

Rp0: existing free Hostless server, public Binance data, GitHub Actions free
allowance, Rust toolchain already present; no paid service, no activation.
No API key, private account, order, testnet order, withdrawal, Kill Switch,
autonomy-stage, threshold, production migration, `main` write or Hostless deploy
was performed. `execute_trade=false`, `withdraw=false`, `paper_trade` not
activated in production.

## 6. Resolution status (16 December 2026)

- BOS deployed the updated Hostless allowlist. Direct read-only probes now return
  HTTP 200 for `klines`, `premiumIndex`, `exchangeInfo`, `ticker/24hr` and
  `ticker/price` (bookTicker/depth remain valid with their own bounded limits).
- GitHub Actions run [`49520714620`](https://github.com/rohman35819/radar-ai-v2/actions/runs/49520714620) executed BF-01…BF-08 **8/8 PASS** from the runner with `LIVE_PROBE_ALL_ENDPOINTS=1`, covering real klines, mark price, symbol filters, tickers, retry/replay and rejection cases. The base URL came from a PR-body marker; no URL/secret is stored in source.
- Re-verified on the latest code after the bridge release: run [`49869785404`](https://github.com/rohman35819/radar-ai-v2/actions/runs/49869785404), again **8/8 PASS** (BF-01…BF-08) from the GitHub runner. Evidence PR #440 merged to `develop` as `65486fd4bf8521ed494c9b03fab9454aff368859`; exact-head tests `49869785259` and security `49869785334` SUCCESS.
- `nexus-quant-agent` was deployed from pinned `main` `527e36db` (v2.4.0): run `49605079200` reported `status=ACTIVE`, `verify_jwt=true`, `updated_at=1797356410066`, metadata changed; idempotent re-run `49605671654` confirmed no drift.
- Selective release into `main`: PR #427 (`527e36db`, tag `v2.4.0`) and final bridge PR #438 (`55d2af78`). Exact-head and post-merge CI passed.
- The public Futures path is therefore verified from the deployed RADAR AI V2 environment and from a non-local GitHub runner. `data.binance.vision` remains historical-only and is not substituted for the live feed.
