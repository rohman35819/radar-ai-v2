# Live verification of extended Binance Futures endpoints — 15 December 2026

BOS confirmed Hostless deployment of `main` commit `527e36db1dafbcf45f279ca387804c3a94c8930d` (tag `v2.4.0`, PR #427). This PR carries no code change: it only records the verification request. The live probe is triggered by the `LIVE_PROBE_BASE` / `LIVE_PROBE_ALL_ENDPOINTS` markers in the PR body and runs from a GitHub Actions runner, not from a local machine.

Direct probe results observed before the CI run:

| Endpoint | Result |
|---|---|
| `/fapi/v1/premiumIndex` | HTTP 200, `markPrice` / `indexPrice` present |
| `/fapi/v1/exchangeInfo` | HTTP 200, futures symbol metadata present |
| `/fapi/v1/ticker/24hr` | HTTP 200, `lastPrice` / `closeTime` present |
| `/fapi/v1/ticker/price` | HTTP 200, `price` / `time` present |

The opt-in CI test BF-08 verifies that the Rust client validates each of these payloads (schema, freshness, symbol filters and reason-coded failures). No order, withdrawal, live trading, Kill Switch, autonomy-stage or threshold change is involved. `paper_trade=false`, `execute_trade=false`, `withdraw=false` remain unchanged. Rp0.
