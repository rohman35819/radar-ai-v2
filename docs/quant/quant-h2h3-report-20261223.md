# Pre-registered H2 + H3 experiment — 23 December 2026

Protocol: `docs/quant/preregistration-h2h3-20261223.md`, commit **`b040239a8e8d1b49260002f69b837a9fff7a4ffd`** written before execution and unchanged. **Keputusan: kandidat tidak layak.** Threshold 0,65/0,60, strategi produksi, parameter risiko, Kill Switch, Autonomy Stage, worker dan safety flag tidak diubah. Rp0.

## 1. Universe, data & point-in-time liquidity
- BTCUSDT, ETHUSDT, SOLUSDT; **105 file klines bulanan 1h** (2024-01…2026-11) + **105 file `bookDepth` harian** (tanggal 15 tiap bulan), seluruhnya lolos `CHECKSUM`.
- Satu keputusan per hari kalender pada bar H1 tertutup terakhir, warmup 140 bar, horizon 12, fee 4 bps/sisi, slippage 1 bps/sisi, funding 0,01%/8h. **3.045 keputusan** (train 1047, validation 510, OOS 1044, holdout 444).
- Spread & likuiditas historis **point-in-time** (hanya bar ≤ i): spread proxy `(high-low)/close*10000` dan median `close*volume` 20 bar sebelumnya. Audit stratified terhadap `bookDepth` nyata pada 105 tanggal: **105/105 cocok**, directional agreement **77,14%** terhadap ambang $80M ±1%. Keterbatasan jujur: arsip `bookTicker` publik hanya 2024-02…2024-04, sehingga spread bid/ask historis untuk periode lain tidak tersedia dan proxy candle diberi label jelas, bukan quote asli; forward memakai real book live.

## 2. Empat lengan & leakage
| Lengan | Definisi |
|---|---|
| A | baseline composite × riskGate |
| B | **H2 saja**: `risk_cal=0.5+0.5*percentile_rank(trailing140 margin_of_safety)` |
| C | **H3 saja**: regime gate ≥140 bar (vol 0,20–1,00 & |slope_z| ≥0,5) |
| D | H2 + H3 |

Leakage: `temporal_splits=true`, `past_only_warmup=true`, `past_only_risk_calibration=true`, `past_only_regime=true`, `no_future_liquidity=true`, `no_oos_parameter_fitting=true`.

## 3. Hasil train / validation / OOS / holdout
| Split | Keputusan | Regime lolos | Sinyal A/B/C/D | Net PnL / PF / DD |
|---|---:|---:|---:|---|
| train (2024) | 1047 | 875 | 0 / 0 / 0 / 0 | 0 / n/a / 0 |
| validation (2025 H1) | 510 | 380 | 0 / 0 / 0 / 0 | 0 / n/a / 0 |
| **OOS (2025 H2–2026 H1)** | **1044** | **918** | **0 / 0 / 0 / 0** | **0 / n/a / 0** |
| holdout (2026 H2) | 444 | 391 | 0 / 0 / 0 / 0 | 0 / n/a / 0 |

Per regime: `mid_vol` 1539, `high_vol` 1129, `low_vol` 377 keputusan → **0 sinyal** di semua lengan dan semua regime. Per simbol/timeframe (H1): 0 sinyal pada BTC/ETH/SOL.

## 4. Forward validation real-book
Probe live `/fapi/v1/ticker/bookTicker`, `/fapi/v1/depth?limit=100`, `/fapi/v1/klines` (9 request) pada 2026-12-23 06:01 UTC: **72 sampel per lengan**, **0 sinyal A/B/C/D**.

## 5. Kesimpulan
H2 dan H3 tidak menghasilkan satu pun sinyal pada 3.045 keputusan multi-tahun maupun 72 sampel real-book. Akar tetap konsensus arah: composite produksi tidak mencapai 0,65 meski risk calibration dan regime filter diterapkan. Tidak ada kandidat yang layak dipromosikan dan tidak ada proposal perubahan produksi.

## 6. Provenance
`docs/quant/quant-h2h3-evidence-20261223.json`; Supabase `nexus.quant_research_evaluations` provenance `quant-h2h3:2026-12-23`, idempoten. 105/105 checkpoint atomik, 0 error. Paper Trading **BLOCKED** sampai sinyal asli `ACCEPTED` dan E2E posisi virtual produksi terbukti.
