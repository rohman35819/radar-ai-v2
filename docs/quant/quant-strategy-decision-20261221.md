# Quant strategy decision — 21 December 2026

## Keputusan: **Kandidat tidak layak** (tidak ada yang dipromosikan)

Tidak ada perubahan pada threshold aktif 0,65/0,60, strategi produksi, Kill Switch, Autonomy Stage, parameter risiko, worker, atau safety flag. Tidak ada order Binance/Testnet, withdrawal, akun privat, atau biaya.

## 1. Audit enam metode sebelumnya
12 evaluasi di Supabase (12 provenance unik) sesuai evidence: seluruh metode 0 trade OOS pada backtest Jan–Mar 2025; `momentum_regime` 5 sinyal train → 0 OOS. Expectancy/PF/win-rate/DD tidak terdefinisi.

## 2. Survivorship & listing
Arsip publikBinance USD-M memuat **1.095 simbol**, sementara **517** eligible saat ini; **418** simbol arsip tidak lagi eligible (delisted/berubah listing). Walk-forward memasukkan **2 simbol delisted** (`AGIXUSDT`, `ALPHAUSDT`) bersama 3 survivor (BTC/ETH/SOL), sehingga tidak hanya menguji aset yang bertahan. Keterbatasan: hanya 2 delisted sample, bukan seluruh 418.

## 3. Walk-forward 4 regime (2025)
Fold: Jan–Feb→Mar, Apr–May→Jun, Jul–Aug→Sep, Oct–Nov→Dec; 120 candle tertutup/bulan per simbol, horizon 12, biaya 0,06% round-trip, checksum terverifikasi.

| Metode | Train sinyal | OOS sinyal | OOS trade | Win rate | Expectancy | PF | Max DD | Fold dengan sinyal |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| current | 0 | 0 | 0 | n/a | n/a | n/a | 0 | 0/4 |
| category_balanced | 0 | 0 | 0 | n/a | n/a | n/a | 0 | 0/4 |
| median_direction | 0 | 6 | 6 | 0,500 | −0,000790 | 0,761 | 0,0187 | 2/4 |
| momentum_regime | 6 | **149** | 149 | 0,430 | **−0,001452** | 0,778 | **0,5655** | 4/4 |
| vol_scaled | 0 | 0 | 0 | n/a | n/a | n/a | 0 | 0/4 |
| risk_percentile | 0 | 0 | 0 | n/a | n/a | n/a | 0 | 0/4 |

Kandidat dengan sinyal terbanyak justru memiliki expectancy negatif, PF < 1, dan drawdown 56,5%. Tidak ada kandidat yang layak.

## 4. Kalibrasi confidence
Bucket |score| pada 2.160 sampel OOS: <0,1 hit-rate 0,228; 0,1–0,2 0,406; 0,2–0,3 0,405; 0,3–0,4 0,378; 0,4–0,5 0,000. Hit-rate **tidak meningkat secara monotonik** dengan confidence; tidak ada bucket ≥0,5, sehingga ambang 0,65 tidak dapat dikalibrasi sebagai probabilitas kualitas prediksi dari data ini. Ini mendukung keputusan untuk tidak menaikkan atau menurunkan gate berdasarkan skor mentah.

## 5. Kontribusi formula
Kontributor absolut terbesar pada sampel audit: `adx_dmi_risk_filter` (+1,400, RISK_FILTER), `rolling_momentum` (−1,126, SIGNAL), `ppo_signal` (−0,859, SIGNAL), `orderbook_spread_risk_filter` (+0,818), `cross_sectional_momentum_signal` (−0,810, RET). Dominasi formula RISK_FILTER dengan peran SIGNAL dan momentum yang saling berlawanan menjelaskan konsensus arah yang lemah serta risk strength yang terpusat.

## 6. Leakage/overfit/kualitas sampel
- Tanpa temporal leakage: warmup 140 bar sebelumnya, sinyal bar i hanya memakai data ≤ i, return i+1→i+12; fold non-overlap.
- Post-hoc risk tetap ada pada band volatilitas `momentum_regime`; metode gagal OOS sehingga tidak dipromosikan.
- Sampel dibatasi 120 bar/bulan dan 2 delisted symbol; ini membatasi generalisasi tetapi tidak mengubah arah kesimpulan (semua metode gagal pada metrik inti).

## 7. Rekomendasi
**Tidak ada proposal perubahan strategi/threshold untuk BOS.** Lanjutkan riset dengan hipotesis pre-registered, seluruh 418 simbol delisted/berubah listing, dan kalibrasi ulang yang memetakan skor ke probabilitas anteseden. Paper Trading tetap **BLOCKED** sampai sinyal nyata lolos gate dan E2E posisi virtual produksi terbukti.

## 8. Bukti tersimpan
`docs/quant/quant-walkforward-evidence-20261221.json`; Supabase `nexus.quant_research_evaluations` total **29 baris** (12 riset + 4 forward + 12 walk-forward + 1 kalibrasi), provenance unik, idempoten (re-run menambah 0). PR #479 merge `8db48cd7`; exact-head CI SUCCESS.
