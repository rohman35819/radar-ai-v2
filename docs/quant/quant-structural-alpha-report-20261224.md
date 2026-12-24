# Structural alpha aggregation + independent risk scoring — 24 December 2026

Pre-registered at **`e5f3c3e8b7fa51bb64351f2afdd18bf112cc126f`** before execution, unchanged. **Keputusan: ketiga tahap ablasi tidak layak.** Threshold 0,65/0,60, strategi produksi, parameter risiko, Kill Switch, Autonomy Stage, worker dan safety flag tidak diubah. Offline research, Rp0, tanpa order.

## 1. Formula pruning berbasis bukti
Registry 200 formula unik (0 duplikat ID) terdiri dari 35 `simulation_greeks_risk/SIGNAL` (termasuk `bid_ask_spread_filter` w1,5, `orderbook_liquidity` w1,4, `gbm_touch_probability` w1,4), 80+6 `RISK_FILTER`, 17+4 `SIZING`, dan **58 alpha murni** (`return_momentum_volatility`/`mean_reversion_statarb` × `SIGNAL`/`RET`). Eksperimen hanya memakai **58 alpha formulas**; seluruh formula risiko dikeluarkan dari arah dan tidak dapat membatalkan skor arah.

## 2. Data & leakage
BTC/ETH/SOL, 105 arsip kline 1h bulanan 2024-01…2026-11 lolos checksum, satu keputusan per hari kalender = **3.075 keputusan** (train 1047, validation 525, OOS 1059, holdout 444), warmup 140 bar, horizon 12, fee 4 bps/sisi, slippage 1 bps/sisi, funding 0,01%/8h, checkpoint atomik 105/105, 0 error. Leakage: `past_only_alpha=true`, `past_only_risk_factors=true`, `train_only_calibration_fit=true`, `validation_only_calibration_selection=true`, `calibration_frozen_before_oos=true`, `temporal_splits=true`.

## 3. Ablasi bertahap (gate tetap 0,65 / 0,60)
| Tahap | Train sinyal | Validation | OOS sinyal | Holdout | OOS net PnL / PF / DD | OOS penolakan |
|---|---:|---:|---:|---:|---|---|
| Stage 1: alpha aggregation saja | 0 | 0 | **0** | 0 | 0 / n/a / 0 | confidence 19, risk 0, both 1040 |
| Stage 2: alpha + probability calibration | 0 | 0 | **0** | 0 | 0 / n/a / 0 | confidence 19, risk 0, both 1040 |
| Stage 3: + independent risk | 0 | 0 | **0** | 0 | 0 / n/a / 0 | confidence 270, risk 0, both 789 |

**Kalibrator (dibekukan sebelum OOS):** logistic dipilih pada validation (Brier 0,248167 vs 0,25), intercept −0,093987, **slope −0,011998**; OOS Brier **0,250571** (lebih buruk dari baseline 0,25), ECE 0,023771, reliability 1.059 sampel prediksi 0,4758 vs observasi 0,4995. Hubungan |alpha| dengan hit-rate tetap negatif.

**Independent risk** (4 faktor point-in-time: volatilitas 140 bar, spread proxy, likuiditas proxy, trailing drawdown) menghasilkan 0 penolakan risk-only di semua split — faktor risiko tidak pernah menjadi penghalang; gate confidence tetap satu-satunya penghalang.

## 4. Forward validation real-book
Live `/ticker/bookTicker`, `/depth?limit=100`, `/klines` (9 request publik) pada 72 sampel: **Stage 1/2/3 = 0 sinyal**.

## 5. Kesimpulan & rekomendasi
Menghilangkan 35 formula risiko ber-role SIGNAL dan 86 RISK_FILTER dari agregasi arah **tidak cukup** untuk mencapai 0,65: 58 formula alpha murni tetap menghasilkan 0 sinyal OOS/forward, dan kalibrasi tetap ber-slope negatif. Ini memperkuat audit PR #494: akar bukan hanya kontaminasi peran, melainkan **kelemahan sinyal intrinsik dari kumpulan formula alpha itu sendiri** pada data nyata. Tidak ada kandidat yang dipromosikan.

Rekomendasi berikutnya (membutuhkan persetujuan BOS terpisah sebelum eksperimen): evaluasi **generasi formula alpha baru** dengan hipotesis yang terdaftar dan label directional 12-bar pada train/validation, bukan penyesuaian threshold atau agregasi dari formula yang sama.

## 6. Provenance
`docs/quant/quant-structural-alpha-evidence-20261224.json`; Supabase `nexus.quant_research_evaluations` provenance `quant-struct:2026-12-24`, idempoten. Paper Trading tetap **BLOCKED** sampai sinyal asli `ACCEPTED` dan E2E posisi virtual produksi terbukti.
