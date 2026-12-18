# Paper Trading Quant gate investigation — 18 December 2026

Status: **BLOCKED**, unchanged. No deploy, no threshold change, no fixture used as a real signal.

## Evidence

Reproducible script: `scripts/quant-gate-evidence.mjs`. Evidence JSON: `docs/quant/quant-gate-evidence-20261218.json`. Base URL is configured via `RADAR_BINANCE_PROXY_BASE`; no URL/credential in source. All 25 combinations use REAL public Binance USD-M klines, REAL ticker, REAL depth and REAL `exchangeInfo` tick size through the allowlisted Hostless proxy. Each engine instance is warmed on 140 real closed bars before the final evaluation. Gates are exactly `supabase/functions/nexus-quant-agent/signal.js` with unchanged 0.65 / 0.60 thresholds.

| Symbol | TF | Closed at | Composite | Risk | State | Rejection reasons |
|---|---|---|---:|---:|---|---|
| BTCUSDT | M5 | 2026-12-18T01:44:59 | 0.16897387753852874 | 0.568952580403784 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| ETHUSDT | M5 | 2026-12-18T01:44:59 | 0.02330489898033658 | 0.5534620419443095 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| SOLUSDT | M5 | 2026-12-18T01:44:59 | -0.08551792918729756 | 0.5755765108038977 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| XRPUSDT | M5 | 2026-12-18T01:44:59 | 0.10609891904055088 | 0.5969694589331345 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BNBUSDT | M5 | 2026-12-18T01:44:59 | 0.1810827415116671 | 0.5509726935680727 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BTCUSDT | M15 | 2026-12-18T01:44:59 | -0.17282338386064455 | 0.5148991786690054 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| ETHUSDT | M15 | 2026-12-18T01:44:59 | -0.1866494588908505 | 0.5004854766157381 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| SOLUSDT | M15 | 2026-12-18T01:44:59 | -0.23475104162048213 | 0.5216848206256847 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| XRPUSDT | M15 | 2026-12-18T01:44:59 | -0.1863546418869274 | 0.52043188730311 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BNBUSDT | M15 | 2026-12-18T01:44:59 | -0.17886490575392483 | 0.48719984308504644 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BTCUSDT | M30 | 2026-12-18T01:29:59 | -0.08022201793192686 | 0.4971089288070291 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| ETHUSDT | M30 | 2026-12-18T01:29:59 | -0.0940916845460324 | 0.4961078294132131 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| SOLUSDT | M30 | 2026-12-18T01:29:59 | -0.17309544587325518 | 0.5166168345461439 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| XRPUSDT | M30 | 2026-12-18T01:29:59 | 0.02102886572343923 | 0.5073519302217548 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BNBUSDT | M30 | 2026-12-18T01:29:59 | -0.06904200303724153 | 0.5071742279315236 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BTCUSDT | H1 | 2026-12-18T00:59:59 | 0.0009853513267383334 | 0.479607396814199 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| ETHUSDT | H1 | 2026-12-18T00:59:59 | 0.10452055773939764 | 0.4800582501448535 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| SOLUSDT | H1 | 2026-12-18T00:59:59 | -0.015993173330310275 | 0.4806410279541975 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| XRPUSDT | H1 | 2026-12-18T00:59:59 | 0.13768802499233332 | 0.4913270311245119 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BNBUSDT | H1 | 2026-12-18T00:59:59 | 0.06062322417933739 | 0.4985497413964532 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BTCUSDT | H4 | 2026-12-17T23:59:59 | 0.0461940923483382 | 0.4119819372946551 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| ETHUSDT | H4 | 2026-12-17T23:59:59 | 0.22969998721235696 | 0.41548255422711966 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| SOLUSDT | H4 | 2026-12-17T23:59:59 | 0.11851995367524575 | 0.43671038804741863 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| XRPUSDT | H4 | 2026-12-17T23:59:59 | 0.16084997864700934 | 0.44621970963538526 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |
| BNBUSDT | H4 | 2026-12-17T23:59:59 | 0.11292540923020802 | 0.42958001775589927 | NO_SIGNAL | DIRECTION_NOT_CONFIRMED, RISK_FILTER_REJECTED |

Summary: **25 combinations, 0 `SIGNAL_READY`**. Failed gate counts: `DIRECTION_NOT_CONFIRMED` 25/25, `RISK_FILTER_REJECTED` 25/25. Every other gate passed on every combination: data freshness, formula coverage, formula history, tick size, spread, liquidity and trade-plan inputs. Depth probe: `limit=50 → HTTP 200`, `limit=100 → HTTP 400` on the currently deployed proxy.

## Root-cause classification

- **Formula / implementation bug:** not the blocker. Coverage and history-ready gates pass on all 25 combos; the engine evaluates a stable set of directional formulas and the self-benchmark exclusion bug was already fixed (PR #416). Composite is a weighted consensus of ~74 heterogeneous directional formulas (momentum vs mean-reversion vs stat-arb) normalized with `tanh(zScore)`; opposing signs cancel, so its practical range is far below 0.65.
- **Data quality:** not the blocker. Real public klines, ticker, depth, exchangeInfo and tick size all used; freshness/spread/liquidity/plan-input gates pass.
- **Proxy configuration:** a separate real defect exists — the Edge Quant Agent requests `depth limit=100` while the deployed proxy allows only up to 50 (HTTP 400). Fixed in code by PR #449 (allowlist now includes 100) but **Hostless redeploy is BOS-gated**. With limit=50 the liquidity gate still passes, so this defect is not the reason for `NO_SIGNAL`; it would however block the live Edge request from completing.
- **Ledger integration:** not the source of rejection. Even if the bridge were deployed, the current Quant output is `NO_SIGNAL`, so no genuine `ACCEPTED` decision can be produced.
- **Strategy / market condition:** the operative cause. `riskFilterStrength` is the weighted mean of in-contract [0,1] risk-safety scores centered near 0.5; `>= 0.6` is an above-average condition. With risk ~0.42–0.56 and composite ~−0.15…+0.28, both gates fail simultaneously. This is strategy-design behavior, not a parsing bug; changing it requires BOS approval.

## Safety

Rp0. No threshold, Kill Switch, Autonomy Stage, `paper_trade`/`execute_trade`/`withdraw`, order, withdrawal, production migration or deploy was changed. No signal or paper position was fabricated.
