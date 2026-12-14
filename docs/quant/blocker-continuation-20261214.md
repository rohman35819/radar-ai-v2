# Lanjutan hambatan — Rust parity dan W1 — 14 Desember 2026

Lanjutan dari PR #416/#417. Semua perubahan bersifat additif dan fail-closed.
Tidak ada threshold, Kill Switch, autonomy stage, capability, secret, migrasi
produksi, deploy, order, testnet order atau withdrawal yang diubah. Rp0.

## 1. Rust — modul Quant terisolasi pertama

Hambatan sebelumnya: tidak ada toolchain/cargo lane. Toolchain sekarang tersedia
di lingkungan kerja (Rust 1.100.1 via Termux), sehingga satu modul terisolasi
dapat dibuktikan tanpa menyentuh engine utama.

- `rust/quant-input/` — crate std-only tanpa dependency eksternal:
  `select_external_benchmark()` adalah parity port dari
  `src/quant/benchmark-input.mts`. Memilih benchmark eksternal, mengecualikan
  diri, gagal tertutup bila tidak ada series eksternal. Tidak ada jalur order,
  withdraw atau live trading.
- `rust/quant-input/src/main.rs` — CLI std-only untuk perbandingan deterministik.
- `test/quant-rust-parity.test.js` RP-01/RP-02 — menjalankan biner Rust dan
  membandingkan hasilnya dengan selector TypeScript pada enam kasus; test
  di-skip hanya bila `cargo` tidak tersedia. RP-02 memastikan implementasi lama
  tidak dihapus.
- `cargo test --offline --manifest-path rust/quant-input/Cargo.toml`: 4/4 pass.
  `node --test test/quant-rust-parity.test.js`: 2/2 pass.
- `.github/workflows/rust-quant-parity.yml` — lane CI tambahan Rp0, `cargo` bawaan
  ubuntu-latest, tanpa action pihak ketiga dan tanpa network crate.

Ini **bukan** port Rust engine penuh. Rencana bertahap tetap: satu modul
terisolasi → parity test hijau → jalankan berdampingan → perluas modul
berikutnya → hapus implementasi lama hanya setelah parity stabil lintas modul.
Keputusan arsitektur produksi tetap BOS-gated.

## 2. W1 — timeframe Quant kelima belas tidak lagi terputus

Sebelumnya ICT mendukung W1 dan ledger mengizinkan W1, tetapi Quant
`TimeframeId` hanya M5/M15/M30/H1/H4/D1 dan filter enqueue bridge mengecualikan
W1. Akibatnya sinyal W1 tidak pernah bisa dinilai Quant.

- Kedua engine (browser `src/quant` dan Edge mirror) kini mendaftarkan
  `W1: { binanceInterval: '1w', periodsPerYear: 52 }`; semua peta
  `Record<TimeframeId, number>` di 15 batch formula dan feeder diperbarui
  (7 hari = 604.800.000 ms). Tidak ada threshold formula yang diubah.
- `supabase/functions/nexus-quant-agent/index.ts`: W1 masuk
  `ALLOWED_TIMEFRAMES` dan pemetaan interval `1w`.
- `supabase/nexus-migrations/20261214_0022_quant_w1_enqueue.sql` (additif):
  mengganti hanya fungsi enqueue bridge agar W1 ikut dipertimbangkan, dengan
  seluruh guard runtime controls, concurrency=1, autonomy_stage=1,
  daily_budget_usd=0 dan grant service_role dipertahankan. Tidak diterapkan ke
  produksi; hanya CI/disposable DB.
- `test/quant-w1-timeframe.test.js` W1-01…W1-04: kontrak timeframe identik di
  dua runtime, izin W1 di Edge agent, guard migrasi, dan evaluasi nyata engine
  pada 140 candle mingguan disertai `buildQuantSignal`.
- `supabase/nexus-migrations/tests/20261214_0022_quant_w1_enqueue_smoke.sql`
  memverifikasi definisi fungsi, guard dan least privilege; langkah CI
  ditambahkan segera setelah smoke 0021.

Verifikasi lokal: `npm test` 804/804, strict TypeScript 5.9.3 clean, `cargo test`
4/4, parity Rust↔TS 2/2, W1 4/4. Exact-head CI pada commit
`13475c230a24020165920936811852132817070a`: [tests 49274522491](https://github.com/rohman35819/radar-ai-v2/actions/runs/49274522491),
[security 49274522492](https://github.com/rohman35819/radar-ai-v2/actions/runs/49274522492),
[Rust parity 49274522553](https://github.com/rohman35819/radar-ai-v2/actions/runs/49274522553),
[bundle 49274522487](https://github.com/rohman35819/radar-ai-v2/actions/runs/49274522487) — semua SUCCESS.
Bot CI sebelumnya menambah commit bundle `bb5f0929`; PR-event runs pada commit itu
berstatus `action_required` (approval workflow), bukan kegagalan test, sehingga CI
diulang pada head akhir. PR #418 MERGED ke develop sebagai
`d08a80b8bb2fdf530352397434d1199b1dc1f9a2`; post-merge develop runs 49275266717,
49275266776 dan 49275267062 SUCCESS. Tidak ada deploy, migrasi produksi, order
atau withdrawal.

## 3. Hambatan yang tetap

- Belum ada keputusan `ACCEPTED` asli: composite/risk tetap di bawah threshold
  yang tidak diubah, sehingga tidak ada proposal nyata untuk paper. Ini bukan
  bug yang bisa diperbaiki tanpa sinyal asli atau perubahan strategi yang
  disetujui.
- `fapi.binance.com` tidak terjangkau dari lingkungan ini; bukti DB penuh dengan
  data futures masih memerlukan proxy allowlisted yang dapat diakses.
- Metrik win rate / profit factor / expectancy tetap undefined karena 0 sinyal.
- Rust engine penuh dan deploy lane produksi memerlukan keputusan arsitektur BOS.

## 4. NEXT

Bila BOS menyetujui: deploy Quant Agent yang sudah mencakup W1 + migrasi 0022,
jalankan satu siklus ICT W1 segar → Quant → Risk → proposal, lalu paper entry
dan staged exits pada disposable DB. Jangan menurunkan threshold atau
mengaktifkan live trading.
