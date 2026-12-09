# Hambatan 14 — Monitoring dan Audit

Tanggal: 10 Desember 2026  
Lead: Divisi 01 — Security & Reliability  
Pendukung: Divisi 05 — QA / Testing, Divisi 06 — Agent Platform  
Branch: `feat/nexus-owner-audit-monitoring-20261210`

## Tujuan dan status

Membuat jejak audit otomatisasi yang dapat dibaca ulang oleh NEXUS pada sesi baru, tanpa membuka data lintas-owner, payload mentah, atau mengubah kemampuan eksekusi. Implementasi pada branch ini berstatus **IN_PROGRESS** sampai exact-head CI dan review selesai. Tidak ada migrasi atau Edge Function production yang diterapkan.

## Temuan kode sebelum perubahan

- `nexus.audit_events` telah menjadi ledger append-oriented untuk task claim/start/heartbeat/finish, lease expiry, worker tick, evaluation dan beberapa aksi orchestration.
- `nexus_owner_scoped_platform_overview` sebelumnya hanya mengembalikan hitungan audit milik owner, bukan detail event.
- Status task menyimpan `output_ref` yang dapat berisi hasil atau error. Mengembalikan nilai mentah tersebut ke chat berisiko membocorkan payload.
- NEXUS membaca snapshot platform pada setiap chat, tetapi belum memiliki feed event audit terstruktur untuk menjelaskan task yang gagal/retry/dead-letter pada sesi baru.

## Perubahan pada branch

1. Migration `supabase/nexus-migrations/20261210_0022_nexus_owner_audit_feed.sql`
   - Menambah RPC read-only `nexus_owner_audit_feed(owner, limit)`.
   - Mengikat task/event ke owner terautentikasi; event worker yang terkait task dihubungkan melalui task ID.
   - Mengembalikan status task, attempt/max_attempts, safe failure reason, event outcome, correlation ID, dan waktu.
   - Menyaring metadata hanya pada field/kode allowlist; tidak mengembalikan input_ref, output_ref mentah, detail bebas, secret, atau konten percakapan.
   - Menambah ringkasan worker tick global yang disanitasi (outcome, waktu, label worker; tanpa invocation ID/task ID/detail).
   - EXECUTE hanya untuk service_role; anon/authenticated/public ditolak. Batas query 100 event dan 50 task.

2. `supabase/functions/nexus-chat/index.ts`
   - Menambah action read-only `audit_history`.
   - Memuat feed audit owner-scoped pada setiap permintaan chat dan menyisipkan bukti terverifikasi ke konteks NEXUS.
   - Menginstruksikan NEXUS membedakan queued/running/succeeded/failed/dead_letter/rejected/NOT_VERIFIED, menjelaskan reason code yang tercatat, dan tidak menyamakan proposal/task dengan order atau fill.
   - Jika feed gagal dibaca, NEXUS harus menyebut status NOT_VERIFIED; ketiadaan feed bukan bukti tidak ada pekerjaan.

3. Pengujian
   - `supabase/nexus-migrations/tests/20261210_0022_nexus_owner_audit_feed_smoke.sql`: privilege boundary, owner isolation, worker tick, failure reason, redaction, bounded input.
   - `test/nexus-owner-audit-feed.test.js`: kontrak migration, endpoint, konteks sesi baru dan batas keamanan.
   - `.github/workflows/test.yml`: menjalankan migration dan smoke pada disposable PostgreSQL CI.

## Keamanan dan batas

- Tidak mengubah Kill Switch, pause, autonomy stage, concurrency, budget, runtime worker, atau capability manifest.
- `paper_trade=false`, `execute_trade=false`, `withdraw=false` tetap wajib.
- Tidak menambah dependency atau layanan berbayar; desain menggunakan Supabase/PostgreSQL dan GitHub Actions yang sudah ada.
- Tidak mengirim order, tidak mengakses private Binance, tidak melakukan withdrawal.
- Tidak ada production migration, Edge Function deployment, Hostless build, atau LIVE change dari branch ini.

## Verifikasi

- Commit branch awal dan perubahan tercatat di GitHub; exact-head CI masih harus diperiksa setelah push terakhir.
- Tes lokal belum dijalankan karena sesi ini memakai GitHub repository connector tanpa checkout/runtime repository.
- Hasil PostgreSQL smoke hanya boleh dinyatakan lulus setelah workflow CI exact-head selesai.
- Rollback kode: revert commit PR/branch. Migration additive; rollback DB (jika kelak diterapkan) adalah revoke/drop function dan dua index, tanpa mengubah tabel data.

## NEXT TASK

1. Periksa exact-head GitHub Actions test/security dan perbaiki semua kegagalan.
2. Minta review independen Divisi 01/05 untuk owner isolation, SQL privilege, sanitasi dan klaim status.
3. Setelah gate PR terpenuhi, integrasikan ke `develop`; production migration dan Edge Function deployment tetap memerlukan persetujuan BOS terpisah.
