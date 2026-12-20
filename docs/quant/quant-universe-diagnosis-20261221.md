# Full-universe Quant gate scan and signal diagnosis — 21 December 2026

Threshold unchanged: composite 0.65, risk 0.60. Real public Binance USD-M data via allowlisted Hostless proxy. No fabricated signal, no forced ACCEPTED, no order.

## Scan completion and durability

- Universe: 517 eligible USDT-M perpetuals from `docs/quant/binance-universe-inventory-20261220.json` (spot 3773 / 1393 TRADING / 800 USDT-quote; USDT-M 977 / 705 perpetual / 517 eligible / 460 excluded with reasons; COIN-M outside engine scope).
- Checkpoint `docs/quant/universe-scan-checkpoint.json`: **517/517 terminal, 517 unique symbols, 0 pending** — PASS 0, REJECTED 491, ERROR 26. 16 batch records with start/finish timestamps, durations, error codes and max freshness; checkpoint written after every symbol and resumed across restarts.
- Supabase `nexus.quant_universe_scan_results`: **517 rows** (0 PASS / 491 REJECTED / 26 ERROR), written through `public.nexus_record_quant_universe_scan_batch` with `provenance_ref` unique and `ON CONFLICT DO NOTHING`. Re-run inserted 0 rows — idempotency proven (run `50690856600`). RLS enabled+forced, anon read false, service_role write true (run `50660994158`).
- Hostless regression handled: an external deploy from main commit `fc3f9d70` reverted depth=100 and full-symbol allowlist. Hotfix PR #473 promoted both fixes to main (`1e6402ac`), then workflow run `50690258947` redeployed; live depth=100 → 200 and `4USDT` klines → 200. Migration `20261221_0027` aligns the Supabase symbol constraint.

## Measured gate results (491 REJECTED)

| Gate | Failures |
|---|---:|
| `DIRECTION_NOT_CONFIRMED` | 491 / 491 |
| `RISK_FILTER_REJECTED` | 488 / 491 |
| `MARKET_DATA_STALE` | 458 / 491 |
| `ORDERBOOK_LIQUIDITY_REJECTED` | 369 / 491 |

Composite range **−0.389 … +0.353**; **0** symbols with `|composite| >= 0.65`. Risk range **0.402 … 0.700**; only **3** symbols `>= 0.60`, none combined with a passing direction gate. Result: **0 `SIGNAL_READY`, 0 `ACCEPTED`, 0 virtual positions**.

## Diagnosis

1. **Direction (primary):** the ~186-formula consensus averages heterogeneous directional families; opposing momentum/mean-reversion/stat-arb signs cancel. The empirical composite ceiling on this universe is ~0.35, far below 0.65. This is strategy-design behaviour, not a parsing bug (formula coverage/history gates passed).
2. **Risk (secondary):** risk strength is a weighted mean of per-formula [0,1] safety scores centred near 0.50; only 3/491 reached 0.60. Together with direction this makes a dual-pass essentially unreachable under the active strategy.
3. **Methodology artifact (not a market cause):** 458 `MARKET_DATA_STALE` and 369 `ORDERBOOK_LIQUIDITY_REJECTED` rows came from the scan script using the currently open candle (future `closeTime`) and a depth snapshot not matching that bar. The script is now fixed to filter closed candles; those two gates must not be read as live market-data failure.
4. **ERROR rows (26):** 21 ASCII symbols (e.g. `4USDT`, `ZROUSDT`, `ZECUSDT`) failed with HTTP 400 under the old 5-symbol/short-base proxy allowlist; 5 Unicode-named symbols are unsupported by the public futures proxy and are recorded as ERROR with reason. These are terminal ERROR, not pending and not silently dropped.

Conclusion: even with full-universe coverage, the unchanged gates produce no genuine signal. Resolving this requires an explicitly approved strategy/threshold research track; this report does not change thresholds or fabricate a signal.

## Safety and worker

Paper worker/enqueue remains active for simulation only (`paper_worker_enabled=true`, agent approved, dual opt-in, pg_cron live). Kill Switch false, paused false, Autonomy Stage 1, budget 0, `execute_trade=false`, `withdraw=false`. No Binance/Testnet order, withdrawal, private-account access, threshold, permission or credential change. Rp0.
