# PR #229 — Catatan review & verifikasi Quant Realtime Canvas

Status: **DRAFT**, branch `feat/quant-realtime-canvas` → `develop`. Tidak untuk di-merge sebelum checklist ini selesai dan check exact-head pada head terbaru lulus. Catatan ini hanya persiapan review/verifikasi; tidak menambah fitur atau mengubah scope PR.

## Ringkasan perubahan utama

1. **Satu inti kalkulasi (`src/quant/quantEngine.ts`)**
   - `QuantFormulaEngine` adalah registry plugin: `registerFormula({ id, name, category, weight, evaluate })`.
   - 20 rumus default terdaftar melalui `registerDefaultFormulas()`: return/Z-score, stddev, σ_RV, momentum, Sharpe; mean-reversion vs SMA, OU κ, Pearson r vs BTCUSDT, β hedge, pair spread & spread-Z, half-life AR(1), ADF t-stat sederhana; Monte Carlo GBM TP/SL, kovariansi + PCA power iteration, Greeks BSM sintetis, filter spread/depth, fractional Kelly.
   - `evaluateAll()` mengevaluasi **semua** rumus, menormalkan tiap raw value dengan rolling Z-Score → `tanh` ke [-1,+1], lalu menggabungkannya menjadi `compositeAlphaScore` dan skor per kategori. Plugin yang error diisolasi (`try/catch`) sehingga tidak menjatuhkan engine.
2. **Data feeder & fallback aman (`src/quant/quantFeeder.ts`, `lib/quant-binance-proxy.js`, `server.js:373`)**
   - OHLCV M5/M15/M30/H1/H4/D1 + `bookTicker` + `depth` untuk BTC/ETH/SOL/XRP/BNB dari Binance USDM Futures publik.
   - Karena CSP `connect-src 'self'`, browser memakai proxy same-origin `GET /api/quant/binance`. Proxy hanya mengizinkan 3 endpoint publik, 5 symbol, 6 interval, limit terikat; tidak meneruskan parameter/credential lain. Gagal → 502 `QUANT_BINANCE_UNAVAILABLE`.
   - `buildFetchUrls()` menyusun kandidat direct + proxy; feeder menyimpan data terakhir saat gagal, status `live/degraded/offline`, tanpa crash.
3. **Paper execution (`src/quant/quantFeeder.ts:561`)**
   - SCANNING bila tidak ada skor ≥ 0.65 atau filter gagal: **tidak ada petir, tidak ada posisi**.
   - Entry simulated isolated margin: TP +3% atau ATR, SL −1.5%, maksimal posisi, cooldown, data stale > 90 detik ditolak, sizing Fractional Kelly (heuristik).
   - Auto-close saat TP/SL tersentuh, PnL (termasuk fee) dicatat di log. `live_trading=false`, tidak ada kunci/order.
4. **Visual (`src/quant/QuantTradingView.tsx`)**
   - Bola 3D: rotasi & aura mengikuti realised volatility; hanya **satu cuplikan rumus aktif** per siklus 2,6 detik dengan crossfade halus + counter `{aktif}/{total} FORMULA AKTIF`. Tidak ada lagi semua teks rumus digambar sekaligus.
   - Petir biru-emas keluar saat `SIGNAL_CONFIRMED`/`ENTRY` ke koin & timeframe, dan ditarik kembali ke inti saat `EXIT_TP` (`SELL - PROFIT LOCKED`) atau `EXIT_SL` (`STOP LOSS HIT`). Tidak ada petir saat SCANNING/`SIGNAL_REJECTED`.
   - Panel registry berisi semua rumus dengan skor live, weight, kategori, dan formulir plugin aman (pilih metric existing + weight → `registerFormula`, tanpa `eval` kode user).
5. **Wiring (`public/quant.html:133,140`, `public/quant-live.js`, `src/quant/browser-entry.ts`)**
   - Host `#quant-live-host` dan `<script type="module" src="/quant-live.js?v=1">` adalah **additive**. Menu/tab existing, Research Lab, Formula Lab, Greeks calculator, `/quant.js?v=2`, dan `/api/quant/status` tidak diubah.
6. **Test & dokumentasi**: `test/quant-realtime-canvas-modules.test.js`, `test/quant-binance-proxy.test.js`, perluasan `test/quant-workspace-ui.test.js`, catatan master-context/shared-memory, dan dua catatan review ini.

## Yang **tidak** termasuk PR ini
Auth/login baru, perubahan izin, live trading/withdrawal/order, scheduler/worker, migrasi database, perubahan menu dashboard lain, Hostless deployment. Jangan memasukkan hal tersebut saat review.

## Checklist browser — buka `/quant.html` dengan data publik Binance
- [ ] Halaman termuat tanpa error konsol; `quant.js` (status server) dan `quant-live.js` (modul ESM) keduanya aktif; layout menu lama tidak berubah.
- [ ] HUD `DATA FEED` menjadi `LIVE` (atau `DEGRADED` bila sebagian request gagal). Bila `OFFLINE`, banner fallback muncul dan **tidak ada posisi/sinyal baru**.
- [ ] Mini-candle pada 5 koin bergerak mengikuti harga; timeframe M5/M15/M30/H1/H4/D1 bisa dipilih dan mengganti data.
- [ ] Skor `COMPOSITE ALPHA`, skor kategori, dan skor di panel registry berubah mengikuti tick; counter `x/20 FORMULA AKTIF` bertambah bila plugin ditambahkan via formulir.
- [ ] Bola berputar; kecepatan rotasi & intensitas aura berubah saat volatilitas berubah; hanya satu cuplikan rumus yang tampil dan berganti halus (~2,6 dtk).
- [ ] Saat **tidak ada sinyal**, tidak ada petir dan log hanya menunjukkan `SCANNING`.
- [ ] Saat sinyal valid + filter spread/liquidity lolos, petir menyambar ke koin/timeframe yang ter-scan dan log menampilkan `SIGNAL CONFIRMED` + `ENTRY` dengan TP/SL dan mode `ISOLATED`.
- [ ] Saat harga simulasi menyentuh TP, petir kembali ke inti dengan `SELL - PROFIT LOCKED`, log mencatat PnL positif, posisi hilang, lalu kembali SCANNING.
- [ ] Saat harga menyentuh SL, petir kembali dengan `STOP LOSS HIT`, PnL negatif tercatat, cooldown mencegah entry langsung.
- [ ] Indikator `LIVE TRADING OFF` tetap terlihat; tidak ada permintaan ke endpoint privat, tidak ada dialog auth/login.

## Fokus review kode sebelum merge ke develop

| Area | Lokasi | Yang diperiksa |
|---|---|---|
| Agregasi skor | `src/quant/quantEngine.ts:772,791,825,926,965` | Semua rumus ikut dihitung; normalisasi Z-Score stabil saat history pendek; bobot tidak bisa negatif/duplikat; plugin error tidak menjatuhkan `evaluateAll`. |
| Rumus statistik | `src/quant/quantEngine.ts:375,451,520,583,614` | ADF adalah t-stat sederhana (tanpa klaim p-value); PCA/Greeks/GBM diberi label sintetis/heuristik; σ_RV dipakai sebagai proxy; tidak ada klaim edge OOS. |
| Allowlist proxy | `lib/quant-binance-proxy.js`, `server.js:373` | Hanya 3 endpoint/5 symbol/6 interval; parameter asing tidak diteruskan; timeout 6 detik; error 400/502 tanpa membocorkan detail upstream; tidak ada kredensial. |
| Fetch & fail-closed | `src/quant/quantFeeder.ts:172,261,313,350,392` | Data lama dipertahankan saat gagal; status tidak crash; interval tidak melewati rate limit global; URL proxy menyandikan path dengan benar. |
| Eksekusi paper | `src/quant/quantFeeder.ts:561,772` | Tidak ada entry tanpa sinyal/filter; TP/SL wajib; cooldown & batas posisi; data stale ditolak; PnL fee; `live_trading=false`. |
| Event → animasi | `src/quant/QuantTradingView.tsx:411,847,910` | Petir hanya untuk `SIGNAL_CONFIRMED`/`ENTRY`/`EXIT_*`; SCANNING/rejected tidak memicu petir; RAF/listener dibersihkan di `destroy()`. |
| Render inti | `src/quant/QuantTradingView.tsx:306` | Hanya satu cuplikan rumus + counter; rotasi/aura mengikuti volatilitas; tidak ada lagi loop teks semua rumus di dalam bola. |
| Registry & plugin UI | `src/quant/QuantTradingView.tsx:718,736` | Plugin hanya memilih metric engine yang ada; tidak ada `eval`/Function; duplikat id ditolak; daftar ikut ter-update. |
| Wiring & CSP | `public/quant.html:133,140`, `src/quant/browser-entry.ts`, `public/quant-live.js` | Script lama tidak dihapus; modul ESM hanya same-origin; bundle regenerasi dari source; tidak ada secret di bundle. |

## Bukti check exact-head (PR #229)
- PR run `46433571474`: `test` ✅, `Branch source policy` ✅.
- Security run `46433571430`: `Secret detection (Gitleaks)` ✅, `Filesystem dependency and secret scan (Trivy)` ✅.
- Push run `46433562809`: `test` ✅, branch policy `skipped` (wajar untuk push non-PR).
- Lokal: `tsc --noEmit` ✅, `npm test` 321/321 ✅, `npm run test:python` ✅.
- **Wajib diulang pada head/merge commit terakhir** sebelum merge; bukti di atas tidak otomatis berlaku setelah perubahan baru.

## Risiko & rollback
- Risiko utama: konsumsi API publik/rate limit, perubahan data feed, dan interpretasi skor yang keliru bila dianggap sinyal investasi. Mitigasi: proxy read-only, label PAPER ONLY, filter risiko, tidak ada order.
- Rollback: kembalikan `public/quant.html` (hapus host + module script) atau revert commit pada branch; route proxy dapat dinonaktifkan tanpa migrasi data. Tidak ada state persisten yang perlu dihapus.
- Manual divisional review: **belum dilakukan** (temporary override aktif). Bukti yang tersedia adalah self-review + CI/security exact-head di atas.
