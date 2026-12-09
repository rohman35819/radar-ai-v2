# Hambatan 9 — Audit & Guard Kualitas Data Pasar
Tanggal: 10 Desember 2026 (Asia/Jakarta)
Status: patch terisolasi di branch; belum PR, belum merge, belum production.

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
