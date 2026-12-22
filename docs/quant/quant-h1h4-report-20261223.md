# Pre-registered H1 + H4 factorial experiment — 23 December 2026

Protocol: `docs/quant/preregistration-h1h4-20261223.md`, commit **`be81ee6cf3743c114607d36b2eac9a1054704ade`** (written before results, unchanged). Production threshold 0.65/0.60, active strategy, worker and all safety flags unchanged. **Hasil: 0 sinyal, 0 ACCEPTED — kedua hipotesis gagal memperbaiki gate ke tahap layak.**

## 1. Sampel & periodisasi
- Split simbol disjoint dari 104 FULL_12 delisted + 3 survivor: **12 train / 12 validation / 12 OOS**, 4 window 2025 (Mar, Jun, Sep, Des) × 24 bar tertutup = **144 task, 3.456 observasi bar**.
- Leakage: `symbol_disjoint=true`, `time_windows_disjoint=true`, `no_fitted_oos_parameters=true` (multiplier H1 0,25 dan aturan ≥2 kategori ditetapkan sebelum hasil); warmup 140 bar, horizon 12 bar.

## 2. Empat lengan factorial
| Lengan | Definisi |
|---|---|
| A | baseline composite + mikrostruktur sintetis |
| B | **H1 saja**: down-weight `simulation_greeks_risk/SIGNAL` ×0,25 + agreement ≥2 dari 3 kategori + mikrostruktur sintetis |
| C | **H4 saja**: composite + real `/ticker/bookTicker` & `/depth?limit=100` |
| D | **H1 + H4** |

## 3. Hasil H1 dan H4 terpisah (agregat per split)
| Split | Lengan | Bar | Risk lolos | Arah lolos | Signal-ready | Agreement | Liquidity gagal | Conflict pos/neg/flat |
|---|---|---:|---:|---:|---:|---:|---:|---|
| OOS | A | 1152 | 1152 | 0 | 0 | 0 | 1152 | 4964 / 4536 / 97636 |
| OOS | B (H1) | 1152 | 1152 | 0 | 0 | 672 | 1152 | 4964 / 4536 / 97636 |
| OOS | C (H4) | 1152 | 1097 | 0 | 0 | 0 | 1097 | real book |
| OOS | D (H1+H4) | 1152 | 1097 | 0 | 0 | 641 | 1097 | real book |
| Train | A / B / C / D | 1152 each | 768 / 768 / 598 / 598 | 0 | 0 | 0 / 322 / 0 / 239 | 1056 / 1056 / 677 / 677 | 14434 / 14354 / 78348 |
| Validation | A / B / C / D | 1152 each | 1056 / 1056 / 949 / 949 | 0 | 0 | 0 / 288 / 0 / 241 | 1152 / 1152 / 1029 / 1029 | 4825 / 6500 / 95811 |

**Arah lolos 0/3.456 di semua lengan.** H1 menaikkan category agreement OOS dari 0 → 672/1152 (58,3%) tetapi tidak pernah mencapai |score| ≥ 0,65.

## 4. Konflik arah sebelum/sesudah koreksi
- H1 hanya menimbang ulang bobot; tanda formula normalisasi tidak berubah: OOS 4.964 positif vs 4.536 negatif vs 97.636 flat (A dan B identik). Agregasi RISK_FILTER berperan SIGNAL tetap mendominasi bobot.
-mitigasi agreement ≥2 kategori berhasil 672/1152 OOS tetapi skor akhir tetap di bawah 0,65.

## 5. Depth/bookTicker nyata & penolakan likuiditas (H4)
- **3.031 sampel real book** (`book_ok=3031`, `book_errors=0`).
- Dengan ambang engine (`maxSpreadBps=10`, `minBookLiquidityUsd=250.000`), **liquidity_pass 228 / liquidity_fail 2.803 (92,5% gagal)** dan `spread_pass 228 / spread_fail 2.803` pada lengan real.
- Artinya: mikrostruktur sintetis RCA sebelumnya terlalu optimistis; data book nyata pada simbol delisted justru menambah penolakan spread/likuiditas. H4 **tidak** menyelamatkan sinyal, melainkan mengonfirmasi bahwa sebagian besar simbol delisted tidak memenuhi kriteria likuiditas produksi.

## 6. Fold per window, leakage, dan kandidat ACCEPTED
Setiap window (Mar/Jun/Sep/Des) pada train/validation/OOS: **0 signal-ready** untuk A/B/C/D. `DIRECTION_NOT_CONFIRMED` tetap 100%; `RISK_FILTER_REJECTED` turun menjadi 55/1152 OOS pada C/D namun tidak pernah berpasangan dengan arah lolos. **0 kandidat ACCEPTED, 0 trade, expectancy/PF/DD undefined.**

## 7. Provenance & rekomendasi berikutnya
- Evidence `docs/quant/quant-h1h4-evidence-20261223.json` (144/144 checkpoint atomik); Supabase `nexus.quant_research_evaluations` provenance `quant-h1h4:2026-12-23`, idempoten.
- **Eksperimen berikutnya paling bernilai:** H1b — normalisasi per-kategori (z-score rolling 140 bar) + agensi arah mayoritas kategori pada **hanya simbol yang lolos likuiditas real** (228/3.031 sampel hari ini ≈ 7,5%, diperketat ke simbol dengan spread ≤10 bps & depth ≥$250k stabil), dengan risk filtering real, pre-registered, split simbol disjoint, ~36 simbol × 4 fold ≈ 20–30 menit / 4 worker / Rp0. Ini menghadapi akar terakhir: skor arah yang tidak pernah mencapai 0,65, dengan data likuiditas yang benar-benar layak.
- Tidak ada proposal perubahan strategi/threshold produksi. Worker tetap simulasi; tidak ada order/Testnet/withdrawal/akun privat/biaya. Paper Trading **BLOCKED**.
