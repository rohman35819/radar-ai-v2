# Hambatan 9 — Audit & Guard Kualitas Data Pasar
Tanggal: 10 Desember 2026 (Asia/Jakarta)
Status: patch terisolasi di branch; belum PR, belum merge, belum production.
Pembaruan 11 Desember 2026: validasi Hambatan 9 dilengkapi (lihat bagian "Penyelesaian 11 Desember 2026" di bawah).

## Temuan terverifikasi pada main
- Quant Agent mengambil Binance USD-M klines, bookTicker, dan depth.
- Parser candle lama memvalidasi bentuk/nilai OHLCV, mengabaikan candle belum tertutup, lalu memeriksa jarak antar-openTime. Parser belum membedakan duplikat, urutan salah, dan keterlambatan data dengan reason code yang eksplisit.
- Validasi simbol hanya memakai pola nama `[A-Z0-9]{2,15}USDT`; belum memverifikasi exchangeInfo status TRADING, contractType PERPETUAL, quoteAsset USDT dan marginAsset USDT.
- bookTicker/depth sudah menjadi input engine. Engine memakai maxSpreadBps=10 dan minBookLiquidityUsd=250000; ambang ini tidak dilonggarkan. Parser lama belum menolak level order book yang tidak terurut atau crossed.
- Quant Engine main mendukung M5/M15/M30/H1/H4/D1; W1 belum tercantum.
- Scheduler lengkap enam timeframe tidak terbukti di main. PR #372 masih OPEN/DRAFT, target develop, mergeable=false, dan hanya pilot BTCUSDT/ETHUSDT M5. Tidak ada bukti jadwal M15/H1/H4/D1/W1 telah aktif di production.

## Perubahan branch `feat/market-data-quality-guards`
- Tambah `supabase/functions/nexus-quant-agent/market-data-quality.js`:
  - hanya menerima simbol aktif USDT perpetual dari Binance exchangeInfo;
  - validasi candle tertutup, urutan, duplikat, gap, nilai OHLCV, future timestamp, dan umur data maksimal dua interval;
  - validasi best bid/ask dan kuantitas bookTicker;
  - validasi order book memiliki lastUpdateId, minimal lima level per sisi, harga terurut dan tidak crossed.
- Integrasikan validator tersebut ke ingress Quant Agent.
- Tambah W1 (Binance `1w`, 604800000 ms, 52 periode/tahun) ke timeframe engine dan Quant Agent.
- Tambah `test/nexus-quant-market-data-quality.test.js` untuk simbol, candle, ticker, dan order book.
- Tidak mengubah threshold spread/depth, formula, risk gate, runtime control, permission, database, secret, deployment, atau jalur order.

## Batas dan risiko yang belum ditutup
- Binance REST depth dan bookTicker tidak menyediakan timestamp event yang sama untuk membuktikan sinkronisasi snapshot; lastUpdateId dipertahankan/validasi, tetapi belum dilakukan REST snapshot + diff-depth WebSocket sequence reconciliation.
- Validasi simbol membuktikan status kontrak, bukan kelayakan likuiditas sepanjang waktu. Depth/spread engine tetap menjadi gate; minimum notional/lot/tick filter belum dijadikan filter eligibility data pada task ini.
- Penjadwalan enam timeframe belum diimplementasikan/diaktifkan. Perlu scheduler RPC/worker yang menjadwalkan hanya candle tertutup, publication grace, idempotency per symbol/timeframe/candle, dan backpressure. PR #372 saat ini hanya M5 pilot di develop.
- No DB/runtime evidence was queried for six timeframe schedules; no production task history was asserted.

## Bukti pengujian dan integrasi
- Lima test case baru ditambahkan. CI pertama #5233 menemukan satu fixture out-of-order yang ambigu (291/292); fixture diperbaiki agar benar-benar terbalik urutannya.
- CI push #5242 pada commit `134f4e18e5f8908c3ff1bb7794b0a48625f4cd92`: **292/292 tests PASS**; seluruh langkah PostgreSQL disposable smoke pada workflow juga PASS. Tidak ada perubahan DB production.
- Deno/TypeScript Edge Function typecheck dan security scan exact-head belum tersedia; workflow push hanya menjalankan npm test + disposable DB checks.
- Code-validation commit: `134f4e18e5f8908c3ff1bb7794b0a48625f4cd92` (`test(data): clarify closed-candle fixture scope`). Semua commit setelahnya hanya memperbarui dokumentasi/handoff; branch `feat/market-data-quality-guards` tetap terisolasi dan 0 commit behind main.
- Tidak ada deployment Hostless atau Supabase Edge Function yang dilakukan.

## Safety
Rp0/free-tier only. Tidak ada perubahan Kill Switch, autonomy stage, paper_trade, execute_trade, withdraw, private account read, migration production, live order, atau withdrawal.

## Penyelesaian 11 Desember 2026
Status: **siap di-review** di `feat/market-data-quality-guards`; belum PR, belum merge, belum deploy.

### File baru / diubah
- `src/quant/marketDataQuality.ts` (baru): guard terpusat untuk jalur Quant frontend/feeder. Reason code eksplisit, `parseClosedCandles`, `parseBookTicker`, `parseOrderBook`, `validateSpreadAndDepth`, `checkCrossTimeframeConsistency`, `applyQualityGate` (universe × 6 timeframe).
- `src/quant/quantFeeder.ts`: parser lama yang membuang baris buruk diganti guard fail-closed; W1 masuk `emptyCandles`; request kline `limit+1` agar bar terbuka dibuang tanpa mengurangi jumlah histori tertutup; spread/depth divalidasi dengan ambang engine (10 bps / USD 250.000); `publish()` dan subscriber hanya menerima snapshot hasil `applyQualityGate`.
- `src/quant/quantEngine.ts`: W1 (`1w`, 52 periode/tahun) ditambahkan ke `TimeframeId`, `TIMEFRAMES`, `TIMEFRAME_META` agar selaras dengan engine Edge Function.
- `supabase/functions/nexus-quant-agent/market-data-quality.js`: reason code baru `KLINE_EMPTY`, `KLINE_VOLUME_INVALID`, `KLINE_PRICE_ANOMALY`, `KLINE_VOLUME_ANOMALY`, `SPREAD_TOO_WIDE`, `LIQUIDITY_TOO_LOW`, `CROSS_TIMEFRAME_*`; `validateSpreadAndDepth`; `checkCrossTimeframeConsistency`/`assertCrossTimeframeConsistency`.
- `supabase/functions/nexus-quant-agent/index.ts`: sebelum engine dipanggil, agent menarik kline tertutup ringan (`limit=3`) untuk kelima timeframe lain dan menolak request bila konsistensi enam timeframe gagal. Hasil `market_quality.cross_timeframe` ikut dikembalikan.
- `supabase/functions/nexus-agent-runtime/index.ts`, `supabase/functions/nexus-chat/index.ts`, `supabase/functions/nexus-chat/quant-request.mjs`: W1 diterima end-to-end (token `W1`, `1w`, `weekly`, `mingguan`).
- `test/nexus-quant-market-data-quality.test.js`, `test/quant-market-data-quality-gate.test.js` (baru): 18 test untuk seluruh aturan dan skenario gagal.

### Aturan yang aktif & teruji
- Simbol: hanya active USDT perpetual dari exchangeInfo; duplikat metadata ditolak.
- Candle: kosong, shape, OHLC/volume, duplikat, urutan, gap, timestamp masa depan, candle terbuka internal, bar terbuka terakhir dibuang, minimum histori, umur ≤ 2 interval, lonjakan close > 50%, volume > 50× median 20 bar. Diuji pada **M5, M15, H1, H4, D1, W1**.
- Book: ticker symbol/bid-ask/qty; depth lastUpdateId, ≥5 level per sisi, terurut, tidak crossed; spread ≤ 10 bps; total depth ≥ USD 250.000.
- Lintas timeframe: enam series harus ada, tertutup, segar, dan close terakhir dispersion ≤ 75% terhadap median; kegagalan → reject.
- Universe: `applyQualityGate` memeriksa semua simbol × enam timeframe; data buruk di-DROP (`candlesByTimeframe` kosong, `ticker`/`orderBook` null, `lastPrice=0`) sebelum ke Quant/Paper.

### Bukti pengujian & runtime
- `npm test`: **305/305 PASS** (292 baseline + 13 test baru; 18 test pada dua file guard semuanya PASS bila dijalankan terpisah).
- Simulasi runtime gate: universe bersih `ok=true`, 2 simbol × 6 timeframe = 12 series; universe dengan W1 duplikat + spread 13% + depth 3 level menghasilkan rejections `KLINE_DUPLICATE`, `CROSS_TIMEFRAME_MISSING`, `ORDER_BOOK_INVALID`, `SPREAD_TOO_WIDE` dan data yang diteruskan ke Quant = 0 candle, ticker null, order book null.
- `node --check` untuk file JS/MJS yang diubah: PASS. TypeScript compiler/Deno tidak tersedia di environment ini; `node --test` (Node 24 type stripping) berhasil mengimpor dan menjalankan modul `.ts`.

### Catatan sisa risiko
- Deno/TypeScript strict typecheck dan security scan exact-head belum dapat dijalankan di environment offline; perlu dijalankan CI/Divisi 05 sebelum merge.
- Snapshot REST depth + bookTicker masih belum direkonsiliasi dengan diff-depth WebSocket sequence; `lastUpdateId` hanya divalidasi keberadaannya.
- Scheduler produksi enam timeframe belum diaktifkan/diverifikasi. Guard sudah menolak data yang tidak lengkap, tetapi tidak menjadwalkan pengambilan data.
- `public/quant-live.js` (bundle visualizer paper-only) masih menggunakan daftar timeframe lama tanpa W1; tidak termasuk jalur pengiriman sinyal NEXUS ke Quant. Perlu regenerate bila W1 ingin tampil di Canvas.
- Ambang anomali (50% close jump, 50× median volume, 75% lintas-timeframe dispersion) dapat dikalibrasi ulang setelah data produksi tersedia; tidak mengubah threshold spread/depth engine.

## Tindak lanjut lanjutan (dikerjakan; aktivasi produksi masih menunggu Divisi 05)
- `src/quant/quantUniverse.ts` (baru): koin besar `BTCUSDT, ETHUSDT, SOLUSDT, XRPUSDT, BNBUSDT` tetap di urutan teratas, diikuti altcoin hasil scan nyata `ZECUSDT, ZETAUSDT`. Sumber: bukti `quant.universe_scan` 8 Des 2026, scan `285e8dd6-6584-4621-9fca-5f4496762d81` (public Binance USD-M exchangeInfo + 24h tickers, TRADING USDT perpetual, quoteVolumeUsd >= 5.000.000, top-5 volume), tercatat di `RADAR_AI_MASTER_CONTEXT.md` bab 258. Tidak ada simbol rekaan. Feeder, proxy allowlist, dan bundle `quant-live.js` memakai universe yang sama.
- `src/quant/marketDataSchedule.ts` (baru): penjadwalan murni enam timeframe dengan grace publication, idempotency `symbol|timeframe|closed-bucket`, dan backpressure `maxJobs`. Modul ini tidak menyalakan cron/worker dan tidak mengubah runtime control; aktivasi produksi tetap menunggu Divisi 05.
- `src/quant/depthSequence.ts` (baru): `DepthSequenceGuard` merekonsiliasi REST `lastUpdateId` dengan event diff-depth (`U`/`u`): bridge pertama `U <= snapshotId+1 <= u`, deteksi stale/duplicate, gap, orphan, dan payload invalid. Transport WebSocket diff-depth belum dipasang di runtime; modul sudah teruji secara murni.
- `src/quant/marketDataQuality.ts`: `QUALITY_THRESHOLD_RATIONALE` + `resolveQualityOptions()` memungkinkan kalibrasi heuristik (close jump, volume spike, dispersion) lewat override, tetapi spread/depth dipaksa kembali ke ambang engine (10 bps / USD 250.000). `applyQualityGate` memakai resolver ini.
- `public/quant-live.js`: W1 (`1w`, 52 periode/tahun), `W1:[]`, dan tujuh simbol universe ditambahkan ke bundle visualizer paper-only. Bundle masih memakai parser feeder lama; parity guard penuh di Canvas belum termasuk jalur sinyal NEXUS→Quant.
- Test baru `test/quant-market-data-lifecycle.test.js` menguji universe, sequence depth, penjadwalan, override ambang, dan konsistensi bundle W1/safety.
