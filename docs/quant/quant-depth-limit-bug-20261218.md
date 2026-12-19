# Quant Agent / Futures proxy depth-limit mismatch — 18 December 2026

Audit of why no genuine Quant signal reaches Paper Trading found a concrete integration bug in addition to the strategy-design gate result.

## Evidence

- Deployed Quant Agent `supabase/functions/nexus-quant-agent/index.ts:134` requests
  `/fapi/v1/depth?symbol=...&limit=100` (matching `parseOrderBook`'s top-100 depth).
- Read-only allowlisted proxy `lib/quant-binance-proxy.js:27` allowed only
  `[5,10,20,50]`. Live probe on 18 Dec:
  `limit=5/10/20/50 → HTTP 200`, `limit=100 → HTTP 400`.
- `fetchJson` treats `!response.ok` as `PUBLIC_MARKET_DATA_HTTP_400`, so a live
  Quant Agent request could not complete `analysis_complete` at all until this
  mismatch was fixed. This is not a threshold or strategy change.

Real-futures probe using the proxy with `limit=50` (12 combos, BTC/ETH/SOL × M5/M15/H1/H4, real ticker + real depth + real exchangeInfo tick size, warmed 140 bars) still produced only `NO_SIGNAL`: score `−0.15…+0.23`, risk `0.40…0.49`, blockers `DIRECTION_NOT_CONFIRMED`, `RISK_FILTER_REJECTED`; `ORDERBOOK_LIQUIDITY_REJECTED` also appeared where top-50 bid depth was below the engine's liquidity requirement (BTC ~167k USD). The top-100 depth requested by the Edge agent can supply the intended liquidity input, which is why the allowlist is widened rather than lowering any gate.

## Fix

- `lib/quant-binance-proxy.js`: `DEPTH_LIMITS` now `[5,10,20,50,100]` (still explicit allowlist, bounded, no arbitrary limit).
- `test/quant-binance-proxy.test.js`: regression test proves `limit=100` builds the correct upstream URL and that the Edge contract uses it.

## Boundaries

No threshold (0.65/0.60), Kill Switch, Autonomy Stage, `paper_trade`, `execute_trade`, `withdraw`, order, testnet order, withdrawal, production migration or deploy change. Rp0. The fix is code/CI only; Hostless redeploy of the proxy remains BOS-gated.
