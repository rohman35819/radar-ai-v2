# Hambatan 14 — Monitoring dan Audit

Tanggal: 10 Desember 2026  
Lead: Divisi 01 — Security & Reliability  
Pendukung: Divisi 05 — QA / Testing, Divisi 06 — Agent Platform  
Branch: `feat/nexus-owner-audit-monitoring-20261210`

## Status

Implementasi kode telah melewati exact-head GitHub Actions pada SHA `013a3661bb6ba4ac072cbabf0815ba2b99b1882b`: npm test, strict TypeScript, Deno Edge type-check, Python offline tests, disposable PostgreSQL migration dan seluruh smoke test berhasil. Quant browser bundle juga berhasil. Status keseluruhan tetap **IN_PROGRESS** karena review keamanan independen dan integrasi PR belum selesai.

## Temuan sebelum perubahan

- `nexus.audit_events` telah menyimpan peristiwa lifecycle task/worker, tetapi owner-scoped platform overview hanya mengembalikan hitungan audit.
- NEXUS belum menerima daftar event dan alasan task gagal/retry secara konsisten pada setiap sesi.
- Task `output_ref` dapat berisi hasil atau detail error bebas; mengembalikan nilai mentah ke chat berisiko membocorkan payload.
- Tidak ada bukti production audit feed baru sebelum migration/Edge Function diterapkan dengan persetujuan BOS.

## Implementasi

1. `supabase/nexus-migrations/20261210_0022_nexus_owner_audit_feed.sql`
   - Menambah RPC read-only `nexus_owner_audit_feed(owner, limit)`.
   - Mengikat event ke pemilik melalui actor atau task ID/metadata task ID yang cocok dengan `nexus.tasks.requested_by`.
   - Mengembalikan status task, attempt/max_attempts, reason code yang dikenal, event outcome, correlation ID, dan waktu.
   - Memfilter metadata dengan allowlist dan hanya mengembalikan failure reason dari daftar kode yang dikenal. Input/output mentah dan detail bebas tidak dikembalikan.
   - Menambah ringkasan global worker tick terpisah dan disanitasi (outcome, waktu, label worker; tanpa invocation ID, task ID atau detail bebas).
   - EXECUTE hanya untuk `service_role`; anon/authenticated/public ditolak. Batas query 100 event dan 50 task.

2. `supabase/functions/nexus-chat/index.ts`
   - Menambah action read-only `audit_history`.
   - Memuat audit feed owner-scoped pada setiap permintaan chat sehingga sesi baru dapat membaca status durable.
   - NEXUS harus membedakan queued/running/succeeded/failed/dead_letter/rejected/NOT_VERIFIED, menjelaskan reason code yang tercatat, dan tidak menyamakan proposal/task dengan order atau fill.
   - Jika feed gagal dibaca, NEXUS menyatakan NOT_VERIFIED; ketiadaan feed bukan bukti tidak ada pekerjaan.

3. Pengujian
   - `supabase/nexus-migrations/tests/20261210_0022_nexus_owner_audit_feed_smoke.sql`: privilege boundary, owner isolation, worker tick, failure reason, redaction, bounded input.
   - `test/nexus-owner-audit-feed.test.js`: kontrak migration, endpoint, konteks sesi baru dan batas keamanan.
   - `.github/workflows/test.yml`: menjalankan migration dan smoke setelah migration 0021 pada disposable PostgreSQL CI.

## Bukti CI

- Exact-head test: [48416011929](https://github.com/rohman35819/radar-ai-v2/actions/runs/48416011929) — SUCCESS pada SHA `013a3661bb6ba4ac072cbabf0815ba2b99b1882b`.
- Quant browser bundle: [48416011397](https://github.com/rohman35819/radar-ai-v2/actions/runs/48416011397) — SUCCESS pada SHA yang sama.
- Sebelumnya smoke menemukan collision fixture task ID dan asumsi event ownership yang keliru; fixture diisolasi dengan UUID khusus dan exact-head run di atas lulus. Beberapa percobaan SQL awal gagal; tidak dihitung sebagai lulus.
- Tes lokal tidak dijalankan karena sesi ini menggunakan GitHub repository connector tanpa checkout/runtime repository.
- Security scan Gitleaks/Trivy khusus branch ini dan review independen belum ada karena belum dibuat PR.

## Keamanan dan batas

- Tidak mengubah Kill Switch, pause, autonomy stage, concurrency, budget, runtime worker, atau capability manifest.
- `paper_trade=false`, `execute_trade=false`, `withdraw=false` tetap wajib.
- Tidak menambah dependency atau layanan berbayar; memakai Supabase/PostgreSQL dan GitHub Actions yang sudah ada.
- Tidak mengirim order, tidak mengakses private Binance, tidak melakukan withdrawal.
- Tidak ada production migration, Edge Function deployment, Hostless build, atau LIVE change.
- Riwayat API dibatasi 100 event per pembacaan; pagination/cursor untuk riwayat lebih tua masih menjadi peningkatan lanjutan.

## Integrasi dan NEXT TASK

- Branch dibuat dari develop sebelum merge PR #393 dan #400; akan direkonsiliasi dengan develop terbaru dalam merge commit tanpa membuang riwayat branch.
- Repository memiliki 31 PR terbuka pada saat audit. PR baru belum dibuat agar tidak menambah antrean WIP yang sudah jauh melampaui batas 3 PR aktif.
- Setelah rebase: jalankan ulang exact-head CI, lakukan security scan dan review Divisi 01/05 setelah antrean PR ditriase.
- Integrasi kode ke develop memerlukan PR/review. Production migration dan Edge deployment tetap gate terpisah dengan persetujuan BOS.
