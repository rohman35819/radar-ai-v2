# H1b experiment — rolling category z-score + majority consensus — 23 December 2026

Protocol: `docs/quant/preregistration-h1b-20261223.md`, commit **`7df47b7f079c1db9a93e36d6da360a719288c124`** written before execution and unchanged. **Keputusan: kandidat tidak layak.** Threshold 0,65/0,60, strategi produksi, risiko, Kill Switch, Autonomy Stage, worker dan safety flag tidak diubah.

## 1. Simbol lolos likuiditas nyata (Phase B)
Dari **36 kandidat** (12/12/12 symbol-disjoint), real `/fapi/v1/ticker/bookTicker` + `/fapi/v1/depth?limit=100`: **3 lolos** (`BTCUSDT` spread 0,0212 bps / $1,94M; `ETHUSDT` 0,0656 bps / $3,17M; `SOLUSDT` 1,7005 bps / $51,89M). **33 ditolak `LIQUIDITY_FILTER`** (spread >10 bps atau depth <$250k). Permintaan publik: 36 bookTicker + 36 depth + 3 klines + 3 exchangeInfo = **78 request**.

## 2. Sampel valid per fold
Phase A (historis, tanpa seleksi likuiditas → nol look-ahead seleksi): **144/144 task, 3.600 sampel**, 300 per fold (12 simbol × 24 bar) di tiap kombinasi split × window; 0 error. Phase B: **72 sampel** (3 simbol × 24 bar).

| Split | Mar | Jun | Sep | Des | Total |
|---|---:|---:|---:|---:|---:|
| train | 300 | 300 | 300 | 300 | 1200 |
| validation | 300 | 300 | 300 | 300 | 1200 |
| OOS | 300 | 300 | 300 | 300 | 1200 |

## 3. Distribusi skor arah sebelum/sesudah normalisasi
| Metrik | Composite mentah × riskGate | H1b (rolling z 140 + tanh) |
|---|---:|---:|
| min abs | 0,000144 | 0,000000 |
| mean abs | 0,088778 | 0,287545 |
| p95 abs | 0,223713 | 0,491841 |
| max abs | 0,329567 | **0,652190** |

Normalisasi menaikkan skor rata-rata ~3,2× dan akhirnya menghasilkan **1 sampel ≥0,65**, tetapi composite produksi sendiri tetap 0/3600 ≥0,65.

## 4. Konflik arah
- Formula directional: 67.788 positif / 70.956 negatif / 196.056 flat (≈18,8% / 19,7% / 54,5% per formula-bar).
- **2.370 / 3.600 bar (65,8%)** mengalami perpecahan tanda antar kategori (`cat_pos>0` dan `cat_neg>0` bersamaan).
- Konsensus mayoritas ≥2 kategori berhasil membentuk arah pada sebagian besar bar, namun kekuatan |z| tidak konsisten melampaui ambang.

## 5. Sinyal lolos 0,65 & 0,60
- Phase A: **1 sinyal** (train, `BTCUSDT`, 2025-06-29 11:59 UTC, H1b +0,65219, risk 0,624282). **1 trade, win rate 0%, expectancy −0,00227711, PF 0, DD 0,00227711.**
- Phase B real-liquidity: **0 sinyal** dari 72 sampel.
- **0 OOS sinyal, 0 validation sinyal, 0 kandidat ACCEPTED.**

## 6. Hasil OOS per regime & leakage
| Fold | OOS conf pass | OOS risk pass | OOS sinyal |
|---|---:|---:|---:|
| 2025-03 | 0 | 100/300 | 0 |
| 2025-06 | 0 | 125/300 | 0 |
| 2025-09 | 0 | 150/300 | 0 |
| 2025-12 | 0 | 200/300 | 0 |

Leakage: `symbol_disjoint=true`, `time_windows_disjoint=true`, `past_only_rolling_z=true`, `no_liquidity_selection_in_historical_folds=true`, `no_oos_parameter_fitting=true`. Satu-satunya sinyal muncul di train dan merugi → tidak ada bukti generalisasi OOS.

## 7. Biaya komputasi & bukti request
144 task × 164 bar × 200 formula pada 4 worker ≈ **~3 menit**, checksum arsip OK; Phase B 78 request publik ≈ **<1 menit**. Total Rp0.

## 8. Provenance & rekomendasi
- `docs/quant/quant-h1b-evidence-20261223.json`; Supabase `nexus.quant_research_evaluations` provenance `quant-h1b:2026-12-23`, idempoten.
- **Rekomendasi:** jangan promosikan H1b. Satu-satunya sinyal berasal dari train dengan hasil negatif; seluruh OOS dan real-liquidity forward = 0. Eksperimen berikutnya yang lebih bernilai: pre-register **H2 (calibrated risk aggregation) + H3 (regime gate ≥140 bar)** pada 3 simbol yang benar-benar lolos likuiditas real (BTC/ETH/SOL) dengan multi-tahun data, bukan pada kohort delisted berlikuiditas rendah.
- Paper Trading tetap **BLOCKED** sampai sinyal asli `ACCEPTED` dan E2E posisi virtual produksi terbukti. Rp0.
