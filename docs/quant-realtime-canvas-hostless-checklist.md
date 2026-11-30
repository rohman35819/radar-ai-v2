# Catatan pengecekan Hostless — setelah PR #229 di-merge ke develop

Dokumen ini **hanya checklist verifikasi pasca-merge**. Tidak menyatakan build/deploy/LIVE telah terjadi. Isi dengan bukti aktual saat pengecekan; jangan mengisi dari asumsi.

## 0. Prasyarat sebelum menyentuh Hostless
- [ ] PR #229 sudah di-merge ke `develop` dengan merge commit yang terverifikasi (catat SHA).
- [ ] Check exact-head pada **merge commit** tersebut sukses: `test`, `Branch source policy`, Gitleaks, Trivy. Check pada SHA lama bukan bukti untuk SHA baru.
- [ ] Tidak ada perubahan auth/login, izin, kunci, atau live-trading yang ikut masuk ke merge.
- [ ] Release/rollback path diketahui: revert ke SHA rilis sebelumnya yang sehat; tidak ada migrasi database pada PR ini.

## 1. Build & deployment
- [ ] Hostless Build status dicek dari dashboard Hostless: **sukses/gagal**, tanggal, dan commit SHA yang dipakai build.
- [ ] SHA yang terdeploy == SHA merge yang diuji. Jika beda, nyatakan belum terverifikasi.
- [ ] Hostless LIVE (URL publik) dicek terpisah dari GitHub CI dan dari status Build.
- [ ] `public/sw.js` tidak menyimpan `/quant.html` atau `/quant-live.js` di cache shell lama; bila ada cache, lakukan hard refresh/clear shell dan pastikan aset terbaru dimuat.
- [ ] Versi aset: `/quant.css?v=2`, `/quant.js?v=2`, `/quant-live.js?v=1` terlihat di Network tab dan bukan dari disk cache saat uji pertama.

## 2. Route & aset statis
- [ ] `GET /quant.html` → 200, berisi `#quant-live-host`, `<script type="module" src="/quant-live.js?v=1">`, dan script lama `/quant.js?v=2` masih ada.
- [ ] `GET /quant-live.js` → 200 dengan `content-type: text/javascript`; respons bukan HTML fallback.
- [ ] Tidak ada error CSP: `script-src 'self'` mengizinkan modul ESM same-origin; tidak ada percobaan `connect-src` langsung ke `fapi.binance.com` (desain memakai proxy).
- [ ] Menu/tab existing (Overview, Research Lab, Formula Lab, Greeks & Microstructure, Validation, Paper Trading, Risk Control, Process Log) masih berfungsi seperti sebelumnya.

## 3. Proxy data publik (server)
- [ ] `GET /api/quant/binance?path=/fapi/v1/klines&symbol=BTCUSDT&interval=5m&limit=120` → 200 array OHLCV dengan timestamp dan harga wajar.
- [ ] `GET /api/quant/binance?path=/fapi/v1/ticker/bookTicker&symbol=BTCUSDT` → 200 dengan bid/ask numerik.
- [ ] `GET /api/quant/binance?path=/fapi/v1/depth&symbol=ETHUSDT&limit=10` → 200 dengan bids/asks.
- [ ] Penolakan aman: path di luar allowlist, symbol di luar daftar, interval invalid, limit di atas batas → **400** dengan kode `INVALID_QUANT_BINANCE_*`.
- [ ] Saat upstream gagal/diblokir → **502** `QUANT_BINANCE_UNAVAILABLE`, tanpa stack trace/credential; UI menampilkan banner OFFLINE/DEGRADED dan tidak membuka posisi.
- [ ] Header `cache-control` sesuai endpoint (klines 30 dtk, ticker/depth 2 dtk); tidak ada header otorisasi diteruskan ke Binance.

## 4. Perilaku canvas dengan data nyata
- [ ] HUD `DATA FEED` = LIVE (atau DEGRADED); candle bergerak; pergantian timeframe mengganti data.
- [ ] Skor composite, skor kategori, dan skor registry berubah live; counter `x/20 FORMULA AKTIF` benar.
- [ ] Bola berputar, aura mengikuti volatilitas, satu cuplikan rumus berganti halus; tidak ada tumpukan teks.
- [ ] Tidak ada petir saat SCANNING; petir muncul hanya pada sinyal valid yang lolos filter; TP/SL menarik petir ke inti dengan label penutupan dan PnL di log; scanning dilanjutkan.
- [ ] Formulir plugin di panel registry menambah rumus tanpa error dan tanpa `eval`.

## 5. Keamanan & batas finansial
- [ ] Tidak ada kunci API/secret di bundle, HTML, log browser, atau response API.
- [ ] `/api/quant/status` tetap melaporkan `live_execution_enabled: false`, `order_submission_enabled: false`, `withdrawal_enabled: false`, `worker_running: false`.
- [ ] Tidak ada endpoint order/withdraw/transfer yang dipanggil dari halaman; tidak ada UI login/auth baru.
- [ ] Semua label `PAPER ONLY` / `LIVE TRADING OFF` terlihat jelas.

## 6. Hasil pengecekan (isi saat verifikasi)
- Build: status = … | SHA = … | waktu = …
- LIVE: status = … | URL = … | waktu = …
- Data feed: LIVE / DEGRADED / OFFLINE | koin yang teramati = …
- Sinyal/petir teramati: ya/tidak | kode log = …
- TP/SL paper teramati: ya/tidak | PnL log = …
- Temuan/blocker: …
- Keputusan: lolos / gagal (alasan) | next action: …

## 7. Rollback
- [ ] Jika gagal: kembalikan deploy ke SHA rilis terakhir yang terverifikasi, ou/aktifkan kembali aset lama, pastikan `/quant.html` tidak memuat `quant-live.js`.
- [ ] Catat sebab kegagalan di master context dengan bukti, bukan asumsi; jangan klaim LIVE bila build/deploy tidak diverifikasi.
