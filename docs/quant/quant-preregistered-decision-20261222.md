# Pre-registered delisted-aware Quant decision — 22 December 2026

Protocol: `docs/quant/preregistration-delisted-universe-20261222.md`, commit `4519df8e8b2cd96c8cc5d04032c72ab67e3f914f`, pinned in evidence. **Keputusan: kandidat tidak layak.** Threshold 0,65/0,60, strategi produksi, Kill Switch, Autonomy Stage dan parameter risiko tidak diubah.

## 1. Audit 418 simbol delisted
Arsip publik USD-M: **1.095 simbol**, **517** eligible saat ini, **418** tidak lagi eligible. Dari 12 simbol pertama secara deterministik (abjad): 6 memiliki data 2025 terverifikasi (`1000000BOBUSDT` 7 bulan, `1000WHYUSDT` 12, `1000XUSDT` 12, `42USDT` 3, `A2ZUSDT` 6, `ACXUSDT` 12) dan 6 tidak memiliki data (`1000BTTCUSDT`, `AAOIUSDT`, `AAPLUSDT`, `ABBVUSDT`, `ACNUSDT`, `ADBEUSDT`) → `DATA_UNAVAILABLE`, bukan hasil valid. Seluruh file yang dipakai lolos checksum.

## 2. Walk-forward dengan risiko delisting
3 survivor + 6 delisted, 4 fold 2025, 120 candle/bulan, horizon 12, fee+slippage 0,06%, dan **biaya delisting 2%** pada bar terakhir bulan data terakhir simbol. Tujuh kombinasi simbol-fold tanpa data dicatat sebagai tidak tersedia.

| Metode | Train sinyal | OOS sinyal | OOS trade | Win rate | Expectancy | PF | Max DD |
|---|---:|---:|---:|---:|---:|---:|---:|
| current | 0 | 0 | 0 | n/a | n/a | n/a | 0 |
| category_balanced | 0 | 0 | 0 | n/a | n/a | n/a | 0 |
| median_direction | 0 | 6 | 6 | 0,500 | −0,000790 | 0,761 | 0,0187 |
| momentum_regime | 6 | **161** | 161 | 0,466 | **−0,002366** | 0,738 | **0,7933** |
| vol_scaled | 0 | 0 | 0 | n/a | n/a | n/a | 0 |
| risk_percentile | 0 | 0 | 0 | n/a | n/a | n/a | 0 |

Kriteria sukses pre-registered (expectancy > 0, PF > 1,2, DD < 10%, ≥3 fold, ECE lebih rendah) **tidak terpenuhi oleh satu pun metode**.

## 3. Kalibrasi confidence
Logistic train → OOS: intercept −0,203, slope **−0,035** (confidence lebih tinggi tidak meningkatkan, malah sedikit menurunkan probabilitas arah benar). Reliability curve: 3.132 sampel, prediksi 0,4482 vs observasi 0,4422. Brier **0,246661** vs baseline 0,25; ECE **0,006**. Perbaikan Brier sangat kecil dan arah slope negatif: **confidence 0,65 tidak memiliki hubungan prediktif positif yang terukur**. Tidak ada alasan untuk menaikkan atau menurunkan gate.

## 4. Kontribusi formula & kesimpulan
Kontributor terbesar tetap `adx_dmi_risk_filter` ~1,4 (RISK_FILTER), momentum/PPO dengan tanda berlawanan, dan RISK_FILTER berperan SIGNAL. Konsensus arah dan risk aggregation tetap menjadi akar masalah, bukan kualitas data atau worker.

## 5. Provenance & keputusan
- Evidence: `docs/quant/quant-preregistered-evidence-20261222.json`.
- Supabase `nexus.quant_research_evaluations`: total **42 baris** (12 riset + 4 forward + 12 walk-forward + 1 kalibrasi + 12 pre-registered + 1 kalibrasi pre-registered); re-run persistence menambah **0 baris**.
- PR #481 merge `d1455426d6f715745aca4d2bf4dc3a5c7a9da819`; CI exact-head dan post-merge SUCCESS.
- **Tidak ada proposal perubahan strategi/threshold untuk BOS.** Riset lanjutan yang relevan: perluasan dari 6 ke 418 simbol delisted dengan data terverifikasi dan desain kalibrasi ulang, tetap pre-registered.
- Paper Trading tetap **BLOCKED** sampai sinyal nyata lolos gate dan E2E posisi virtual produksi terbukti. Rp0.
