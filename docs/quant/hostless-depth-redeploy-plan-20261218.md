# BOS-gated plan — Hostless redeploy for Futures depth limit 100 — 18 December 2026

NOT EXECUTED. Requires explicit BOS approval of scope, source commit and rollback.

## Why needed

The deployed Quant Agent requests `/fapi/v1/depth?limit=100` (`nexus-quant-agent/index.ts:134`). The currently deployed Hostless proxy build allows only `[5,10,20,50]`, returning HTTP 400 for 100. Exact-head evidence in `docs/quant/quant-gate-evidence-20261218.json`: `limit=50 → HTTP 200`, `limit=100 → HTTP 400`. Code fix is already merged to `develop` in PR #449 (`4624c6dd0eac7e7089fea664634e7b3c1b2d18c9`, head `0f1f316193fd2905a002619d886c892a4e8d36a0`): `lib/quant-binance-proxy.js` `DEPTH_LIMITS = [5,10,20,50,100]` with regression test. The fix is not live until Hostless is redeployed.

## Scope and source

- Source: `develop` commit approved by BOS; must contain PR #449. Verify `git rev-parse HEAD` and `git diff <approved> -- lib/quant-binance-proxy.js` before any action.
- Changed runtime behavior: only the public depth limit allowlist gains `100`; no threshold, control, capability, RLS, order or withdrawal path changes.
- Expected impact: the Edge Quant Agent can complete its real order-book request; strategy gates remain 0.65/0.60. This does not by itself create a signal or paper position.

## Preflight (read-only)

1. Record current Hostless deployment ID/status/commit and app hash.
2. Probe current live proxy: `limit=50 → 200`, `limit=100 → 400`.
3. Backup current build/config and note the exact previous deployment identifier.

## Deploy (only after approval)

Deploy the approved `develop` commit to Hostless using the project's existing deployment mechanism. No new paid service or credential. Do not merge to `main` as part of this action unless separately approved.

## Post-deployment verification (read-only)

1. `limit=5/10/20/50/100` on `/api/quant/binance?path=/fapi/v1/depth&symbol=BTCUSDT` all return HTTP 200 with valid bids/asks.
2. `limit=500` still returns 400 `INVALID_QUANT_BINANCE_LIMIT` (allowlist not widened arbitrarily).
3. klines, bookTicker, premiumIndex, exchangeInfo, ticker/24hr, ticker/price remain HTTP 200 with fresh timestamps.
4. Re-run `scripts/quant-gate-evidence.mjs` with `RADAR_BINANCE_PROXY_BASE` set to the deployed proxy and confirm depth probe `limit_100 = HTTP_200` and no new rejection gate appears.
5. Confirm thresholds unchanged: composite 0.65, risk 0.60.

## Stop conditions

Stop if any endpoint returns malformed/stale data, if arbitrary limits are accepted, if safety flags change, or if a signal appears only because a threshold changed. Roll back immediately.

## Rollback

Redeploy the previously recorded Hostless build/commit. Verify `limit=100 → 400`, all other endpoints unchanged, and that no paper position or ledger record was created during the attempt. No database rollback is needed for this proxy-only change.
