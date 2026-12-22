# Delisted audit + calibration v2 decision — 22 December 2026

**Keputusan: kandidat tidak layak.** Tidak ada perubahan threshold 0,65/0,60, strategi produksi, Kill Switch, Autonomy Stage, parameter risiko, worker, atau safety flag.

## 1. Audit seluruh 418 simbol delisted
Sumber: `data.binance.vision` S3 publik, **333.419 kunci zip** bulan 1h USD-M, dibandingkan dengan 517 simbol eligible dari `/fapi/v1/exchangeInfo`. Metadata: `docs/quant/delisted-universe-audit-20261222.json`.

| Kategori | Jumlah dari 418 |
|---|---:|
| Data historis lengkap & terverifikasi 12 bulan 2025 (`FULL_12`) | **104** |
| Data sebagian (`PARTIAL`, 1–11 bulan 2025) | **44** |
| Tidak ada data 2025 (`NO_2025_DATA`) | **270** |
| Identitas ambigu/berubah (numeric scaled unit, short base, equity-like token) | **44** (flag, bukan kategori eksklusif) |

270 simbol tanpa data dicatat `DATA_UNAVAILABLE`, tidak disintesis, tidak dihitung valid. Periode listing/delisting dinyatakan sebagai bulan pertama/terakhir berkas arsip yang terverifikasi; tanggal pengumuman resmi tidak tersedia di sumber ini.

## 2. Pre-registration & desain kalibrasi v2
Ditulis sebelum eksperimen: `docs/quant/preregistration-symbol-disjoint-calibration-20261222.md`, commit **`8022ea8adef867588a9a5dfdc2c694c26cb6a35f`** (tidak diubah setelah hasil terlihat).
- Pemisahan **simbol** (sha256 deterministik, disjoint) **dan waktu**: 104 FULL_12 + 3 survivor → rasio 64/21/22; sampel komputasi 12/12/12 simbol. Train Jul 2025, validation Agu–Sep 2025, OOS Okt–Des 2025; 60 bar/bulan, warmup 140, horizon 12.
- Biaya: fee+slippage 0,06% round trip, funding 0,01%/8h, **shock delisting 2%** pada bar terakhir Des 2025 untuk simbol delisted.
- Kalibrasi: logistik `sigmoid(a+b|score|)` dilatih hanya pada train, dipilih vs konstan 0,5 berdasarkan Brier validation, lalu dievaluasi sekali pada OOS.

## 3. Hasil train / validation / OOS
36 part simbol selesai dengan checkpoint atomik dan 4 worker paralel disjoint; **3.936 sampel valid** (train 480, validation 1.440, OOS 2.016); 0 data tidak tersedia dalam sampel terpilih.

| Metode | OOS simbol | OOS sinyal | Trade | Expectancy | PF | Max DD |
|---|---:|---:|---:|---:|---:|---:|
| current | 12 | 0 | 0 | n/a | n/a | 0 |
| category_balanced | 12 | 0 | 0 | n/a | n/a | 0 |
| median_direction | 12 | 0 | 0 | n/a | n/a | 0 |
| momentum_regime | 12 | 0 | 0 | n/a | n/a | 0 |
| vol_scaled | 12 | 0 | 0 | n/a | n/a | 0 |
| risk_percentile | 12 | 0 | 0 | n/a | n/a | 0 |

## 4. Kalibrasi confidence
- Dipilih pada validation: `logistic` (Brier 0,224562 vs konstan 0,25).
- Parameter train: intercept −0,635286, **slope −0,073212** (confidence lebih tinggi tetap berkorelasi negatif dengan arah benar).
- OOS: Brier **0,230327** vs baseline 0,25; ECE **0,0138**; reliability 2.016 sampel prediksi 0,3453 vs observasi 0,3591 (satu bucket).
- Artinya: kalibrasi sedikit memperbaiki Brier/ECE, tetapi **tidak menjadikan 0,65 prediktif**; hubungan confidence–hasil tetap negatif.

## 5. Leakage, regime & forward validation
- Tanpa temporal leakage: warmup 140 bar sebelumnya, return i+1→i+12, split simbol disjoint + waktu non-overlap; checksum semua file diverifikasi.
- Regime 2025 Jan–Des diwakili 4 fold sebelumnya (PR #479/#481) dan OOS Okt–Des di kalibrasi v2; tidak ada kandidat yang lolos di regime mana pun.
- Forward validation lanjutan 30 kombinasi nyata (10 simbol × M30/H1/H4, 24 bar terakhir, biaya 0,06%): **0 sinyal** dari 4 metode, 0 trade.

## 6. Provenance & keputusan
- `docs/quant/quant-calibration-v2-evidence-20261222.json`; Supabase `nexus.quant_research_evaluations` **62 baris**, termasuk 20 baris kalibrasi v2 (1 metadata audit + 18 metode/split + 1 model); re-run menambah 0 baris.
- PR #483 merge `6153093729937f1bd3b2309598dd4cc200d343eb`; CI SUCCESS.
- **Tidak ada proposal strategi untuk BOS.** Tidak ada kandidat yang memenuhi standar OOS/forward; gate 0,65/0,60 tetap.
- Paper Trading **BLOCKED** sampai sinyal nyata lolos gate dan E2E posisi virtual produksi terbukti. Rp0.
