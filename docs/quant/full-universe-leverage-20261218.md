# Full-universe USD-M leverage simulation — 18 December 2026 (internal simulation only)

Status: Paper Trading remains **BLOCKED**. No exchange order, testnet order, private-account read, production deploy or migration was performed. Rp0.

## Universe audit (real public data, not invented rules)

Source: read-only `/fapi/v1/exchangeInfo` through `RADAR_BINANCE_PROXY_BASE` (allowlisted Hostless proxy). Snapshot: `docs/quant/binance-usdm-universe-20261218.json` (SHA-256 `63567d729467c3744cd7b371e30021160fbda011f0b9785b88809b715b78a5f3`).

| Measure | Count |
|---|---:|
| Symbols in exchangeInfo | 973 |
| Status TRADING | 825 |
| contractType PERPETUAL | 705 |
| **Eligible USDT-M / USDT perpetual / TRADING** | **517** |

All 517 eligible symbols carry `requiredMarginPercent = 5.0000`, `maintMarginPercent = 2.5000`, so the public `maxLeverage = 1 / 0.05 = 20`. Per-symbol `liquidationFee`, `tickSize`, `stepSize` and `minNotional` are stored verbatim. The project's S3 archive lists 1,000+ USD-M symbol prefixes; execution eligibility follows exchangeInfo status, not archive presence. No leverage number is hardcoded or invented.

Reproducible script: `scripts/binance-universe-snapshot.mjs` (env-configured base, `--fail` curl, checksummed output).

## Leverage accounting (internal simulation)

`src/paper/leverage-accounting.mts` implements fail-closed accounting with no exchange client and no order path:

- `validateSymbolRule` rejects missing/invalid margin rules, precision or leverage bracket, and cross-checks `maxLeverage` against `100 / requiredMarginPercent` so a caller cannot invent a bracket.
- `openPaperPosition` checks the **approved virtual notional/risk cap before leverage**: `notional <= virtualEquity * maxNotionalFraction` where `maxNotionalFraction <= 0.1`. Leverage only reduces `initialMarginUsd = notional / leverage`; it cannot raise exposure.
- `maintenanceMarginUsd = notional * maintMarginPercent/100`.
- Isolated-margin liquidation price: long `entry*(1 - 1/leverage + maintRate)`, short `entry*(1 + 1/leverage - maintRate)`.
- `unrealizedPnl`, `isLiquidated`, `fundingPayment` (long pays positive funding, short receives), and `closePosition` (fee, slippage, partial TP1/TP2/TP3) are deterministic and side-aware.
- Stage sizes and the 0.65/0.60 gates are unchanged. Nothing here can place an order or read a private account.

## Tests and evidence

`test/paper-leverage-accounting.test.js` (LEV-01..05): universe snapshot integrity (517 symbols, checksum, all rules valid), LONG/SHORT margin and liquidation symmetry, exposure cap before leverage, PnL/funding/liquidation fail-closed, and exact partial closes across a simulated worker restart. LEV-01..06 (6/6, including the QA hardening test for bracket mismatch); full suite 830 tests / 828 pass / 0 fail / 2 skipped before the persistence slice.

## Coverage and simulation status (honest)

This slice proves the **universe and leverage arithmetic** for all 517 eligible symbols, not end-to-end scheduler coverage. The 517-symbol ingestion into scheduler/market-data/Quant/Risk and full event replay remain gated on: (a) no genuine signal exists at unchanged 0.65/0.60 gates (25 combos, 0 `SIGNAL_READY`; strategy validation confirms structural consensus failure), and (b) BOS approval for production migration/deploy. No simulated position was fabricated.

## Safety

Rp0. No threshold, Kill Switch, Autonomy Stage, `paper_trade`/`execute_trade`/`withdraw`, order, testnet order, withdrawal, deploy or production migration changed.
