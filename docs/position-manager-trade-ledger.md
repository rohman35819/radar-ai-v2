# Paper Position Manager ⇄ Trade Ledger (Sesi 2, 13–14 Desember 2026)

Status: **kode terisolasi, diuji, belum diaktifkan**. Tidak ada order Binance, tidak ada
kredensial, tidak ada migrasi produksi, tidak ada perubahan Kill Switch / autonomy stage,
tidak ada `execute_trade` / `withdraw`, dan tidak ada `paper_trade` produksi.

## Masalah yang ditutup

Position Manager (APM/Protection) dan paper engine sudah menghasilkan keputusan SL/TP,
tetapi keputusan itu tidak pernah menjadi satu catatan permanen yang menjembatani
`entry → TP1/TP2/TP3 parsial → SL → saldo virtual`. Ledger paper tersebar di file JSON
lokal dan RPC `nexus.paper_*` yang hanya menulis satu `paper.cycle.committed` per task;
`computePositionLedger()` hanya helper diagnostik. Modul ini menambahkan satu kontrak
database milik Position Manager, dengan fence/idempotensi, tanpa mengubah file sesi pertama.

## Yang dibuat

- `src/position-manager/contracts.mts` — kontrak fail-closed untuk akun virtual, posisi,
  proposal, tick harga publik, exit, fence, dashboard, dan `PmDb`.
- `src/position-manager/exit-plan.mts` — logika murni: validasi proposal, konversi ke
  posisi tereksekusi (slippage/fee memakai `computeExecution` dari `src/paper/accounting.mts`),
  evaluasi SL vs TP1/TP2/TP3, ratchet trailing stop **hanya jika** `trailing_stop_enabled`,
  PnL realisasi/ unrealisasi, dan persentase progres target.
- `src/position-manager/price-source.mts` — `BinancePublicPriceSource` (GET publik
  `/api/v3/ticker/price`, HTTPS, timeout, tanpa kunci) dan `StaticPriceSource` untuk tes.
- `src/position-manager/sql-ledger.mts` — adapter RPC `radar_pm.*`; setiap mutasi membawa
  fencing token.
- `src/position-manager/manager.mts` — siklus: baca safety → fence → baca posisi terbuka
  dari DB → harga publik → evaluasi → tulis exit/trailing atomik. `recover()` membuang
  cache RAM dan membaca ulang DB; `stop()` melepas lease.
- `db/migrations/005_position_manager_ledger.sql` — skema privat `radar_pm` (additive):
  `accounts`, `leases`, `proposals`, `positions`, `exit_events`, `rejections`; RLS forced,
  tanpa grant langsung ke `anon`/`authenticated`/`service_role`; trigger append-only.
- `db/tests/005_position_manager_ledger_smoke.sql` — bukti database.
- `test/position-manager-fixtures.mjs` + `test/position-manager-ledger.test.js` — 16 tes
  regresi deterministik (lihat daftar di bawah).

## Kontrak API / dashboard

`PaperPositionManager.snapshot(marks)` → `radar_pm.dashboard(marks)` mengembalikan:

```
{
  account: { paper_only, live_trading, execute_trade, withdraw, autonomy_stage,
             starting_cash_usd, cash_usd, realized_pnl_usd, fees_usd, slippage_usd },
  equity_usd,
  positions: [{
    plan_id, symbol, side, status, entry_price, mark_price, remaining_quantity,
    stop_loss_price, tp1_price, tp2_price, tp3_price,
    progress_pct: [tp1%, tp2%, tp3%],
    realized_pnl_usd, unrealized_pnl_usd, trailing_stop_enabled, reason
  }],   // hanya posisi OPEN; yang tutup tetap ada di events
  events:  [... semua TP1/TP2/TP3/SL dengan fee, slippage, gross/net PnL, reason ...],
  reasons: [...]
}
```

`positions` hanya berisi posisi OPEN (pemulihan setelah restart); closed/stopped dibaca
dari `events` dan tabel `positions` melalui RPC `radar_pm.position(plan_id)`.

## Aturan keamanan dan konsistensi

- Satu transaksi/statement DB per perubahan status + saldo: `open_position`, `apply_exits`,
  `set_trailing_stop` adalah RPC `SECURITY DEFINER` yang memeriksa fence di dalam
  statement yang sama.
- Idempotensi: `idempotency_key = <plan_id>:<stage>` unik; replay menghasilkan `duplicate`
  tanpa perubahan saldo. Stage TP hanya boleh ditulis sekali; SL menutup sisa quantity.
- Fence: `radar_pm.claim` memutar token; worker lama/replay ditolak dan alasannya
  disimpan di `radar_pm.rejections`.
- Stop loss menang atas TP pada tick yang sama (eksekusi worst-case untuk simulated book).
- Trailing stop tidak pernah aktif default; tanpa opt-in strategi, ratchet ditolak.
- Saldo virtual hanya angka di `radar_pm.accounts`; tidak ada koneksi ke akun nyata,
  tidak ada order, tidak ada withdraw. Flag live/execute/withdraw apa pun menghentikan cycle.
- Semua alasan penolakan (proposal invalid, fence invalid, exit invalid, trailing disabled)
  tersimpan permanen di `proposals.reasons` atau `rejections`.

## Test

- `node --test test/position-manager-ledger.test.js` → **16/16** (PM-01…PM-16):
  proposal diterima/ditolak, entry + saldo, TP1 parsial, replay idempotent, TP2+SL,
  SL penuh, trailing non-opt-in, trailing opt-in monoton, restart recovery, fence,
  kill/live safety, dashboard, tick stale, double-process, stop/lease release, limit resize.
- `psql … -f db/tests/005_position_manager_ledger_smoke.sql` → PASS pada PostgreSQL lokal:
  proposal + alasan, claim/fence, entry, TP1, replay, TP2+SL, akun = jumlah ledger,
  trailing opt-in, append-only, restart read, dashboard, renewal/takeover, privilege anon.
- `node --test test/position-manager-provenance.test.js` → **5/5** (PM-17…PM-21).
- `node --test test/position-manager-apm-bridge.test.js` → **5/5** (PMB-01…PMB-05).
- PostgreSQL 18.x lokal: migrasi 003 + 006 + `db/tests/006_position_manager_price_provenance_smoke.sql` → PASS.
- `tsc --noEmit -p tsconfig.json` → clean.

## Provenance harga publik (lanjutan, 14 Desember 2026)

- `src/position-manager/provenance-price-source.mts`: `ProvenancePriceSource` membungkus
  `BinancePublicPriceSource`, membangun `market-observation.v1` dengan payload hanya
  `{ observed_at, price }`, menandatangani canonical JSON via `observationChecksum`,
  memvalidasi `isMarketObservationV1` + `hasValidObservationChecksum`, lalu menulis ke
  `radar_market.market_observations` melalui `SqlObservationSink` sebelum tick dipakai.
  Kegagalan tanda tangan, freshness, atau penulisan → tick dibuang (fail closed).
- `db/migrations/006_position_manager_price_provenance.sql` (additive, disposable DB):
  `radar_market.record_pm_observation(jsonb)` dengan kontrak source `binance:ticker`,
  digest hex64, `checksum = provenance_ref = payload_hash`, dan idempotensi
  `(source, entity_type, entity_id, observed_at, payload_hash)`.
- Test: `test/position-manager-provenance.test.js` 5/5 (PM-17…PM-21) + smoke PostgreSQL
  006 (record, replay duplicate, payload/hash awet, checksum tamper ditolak, anon ditolak).

## Jembatan APM → ledger (lanjutan, 14 Desember 2026)

- `src/position-manager/apm-bridge.mts`: `proposalFromApmPlan()` mengubah `ApmPlan` yang
  valid menjadi proposal ledger dengan `plan_id = apm:<plan_id>` (namespace terpisah dari
  `task:*` / effect key APM), tangga TP1/TP2/TP3 dari `r_multiple × initial_risk`, dan
  fraction dari `fraction_of_original`. Trailing stop **tidak** diwariskan dari policy APM;
  harus diberikan `trailing_stop_enabled: true` secara eksplisit oleh strategi bernama.
- `exitFromApmLeg()` menghasilkan event TP dengan fraksi kuantitas awal dan alasan
  `TPn_HIT_FROM_APM`; `apmStateReason()` memetakan status Protection menjadi reason dashboard
  yang eksplisit (tidak pernah `OK` untuk state yang tidak dikenal).
- Test: `test/position-manager-apm-bridge.test.js` 5/5 (PMB-01…PMB-05): konversi plan,
  penolakan plan cacat, partial exit APM dengan idempotency key namespaced, trailing opt-in,
  dan pemetaan reason.

## Batas / blocker yang tersisa

1. **Rust**: repositori tidak memiliki Cargo.toml, toolchain, atau jalur deploy Rust.
   Menambahkan worker Rust sekarang berarti rewrite infrastruktur CI/deploy yang tidak
   diperlukan untuk menutup blocker ledger; implementasi sengaja mengikuti arsitektur
   Node/TypeScript + Supabase Edge yang sudah ada. Port ke Rust memerlukan keputusan
   arsitektur terpisah dan BOS approval untuk perubahan infrastruktur.
2. Tidak ada aktivasi: migration hanya untuk disposable DB di CI; tidak di-apply ke
   Supabase produksi, tidak ada Edge Function deploy, scheduler, flag, atau worker aktif.
3. Harga publik Binance dipakai lewat adapter read-only; belum dihubungkan ke
   `radar_market.market_observations` (provenance checksum) — dapat ditambahkan sebagai
   langkah berikutnya tanpa mengubah kontrak `PmPriceSource`.
4. Divisi 01/05 manual review tidak performed (temporary override); kontrol objektif:
   16 regresi TS, SQL smoke, strict TS, Gitleaks/Trivy/CI, self-review diff.

Rollback: hapus file `src/position-manager/`, test, doc, dua langkah CI, dan jalankan
`DROP SCHEMA radar_pm CASCADE; DROP ROLE radar_pm_runtime;` hanya pada disposable DB.
Tidak ada data produksi yang diubah.
