# Divisi 06 — Hambatan 9: Ready-to-Send Assignment Messages

> Exact baseline: **`9c1c1a163edb8ac0a918317621f9ea586dd9248e`** (PR #491).
> These messages are prepared for BOS to forward to the respective authorized
> roles. **No assignment, identity, execution or approval has occurred yet.**
> Do not include token/secret values in any message or reply.

## 1. Operator read-only assignment (BOS → authorized operator)

**Peran:** Operator berwenang BOS dengan akses read-only Supabase Management untuk `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`).
**Exact SHA:** `9c1c1a163edb8ac0a918317621f9ea586dd9248e` (PR #491).
**Tugas:** Jalankan 10 pemeriksaan pada `docs/division-06-hambatan9-operator-execution-pack.md` (parity `nexus-scheduled-worker` v15 & `nexus-agent-runtime` v30, `runtime_controls`, `cron.job`, queue status breakdown, audit log/persistensi, dan pencabutan token), lalu perbandingan dashboard/NEXUS pada `docs/division-06-hambatan9-dashboard-consistency-procedure.md` termasuk sesi NEXUS baru.
**Wajib dikembalikan per pemeriksaan:** `PASS / FAIL / NOT VERIFIED` (atau `VERIFIED / MISMATCH / NOT VERIFIABLE` untuk 10 baris parity), timestamp UTC, sumber pemeriksaan, output/bukti yang dapat diaudit (digest/timestamp/ID audit; tanpa token/secret), identitas & peran operator, temuan, tindakan lanjutan; bukti pencabutan token (nama token, scope, created/revoked UTC).
**Dilarang:** mengirim token/secret ke chat/Git/PR/issue; menulis production; mengubah konfigurasi, RLS, permission, secret, Kill Switch, Autonomy Stage; rotasi credential atas inisiatif sendiri; menjalankan pilot.
**Pelaporan bila tidak dapat dijalankan:** tandai `NOT VERIFIABLE` + kode alasan (`NO_READ_SCOPE`, `ENDPOINT_UNAVAILABLE`, `EXTENSION_MISSING`, `TIMEOUT`, `OTHER`), simpan error tersanitasi, tetap cabut token (baris 10).

## 2. Divisi 01 security review assignment (BOS → reviewer independen Divisi 01)

**Peran:** Reviewer independen Divisi 01 Security & Reliability (bukan author/lead).
**Exact SHA yang diperiksa:** `9c1c1a163edb8ac0a918317621f9ea586dd9248e` (PR #491, 38 file, +3068/-6).
**Paket:** `docs/division-06-issue243-div01-security-review-pack.md` + `docs/division-06-independent-review-signoff-template.md` + `docs/division-06-source-parity-matrix.md` + `docs/division-06-additive-migrations-justification.md`.
**6 kontrol wajib:** secret exposure; owner scoping & isolasi data; queue/audit access control (termasuk append-only trigger 0028); Kill Switch & Autonomy Stage; trading/withdrawal guard; permission & RLS tidak berubah tanpa persetujuan.
**Wajib dikembalikan:** PASS/FAIL per kontrol + bukti (file + baris, test, output), temuan kritis & tingkat risiko, rekomendasi perbaikan, identitas/peran reviewer, exact SHA, timestamp UTC, keputusan akhir PASS/FAIL. Jangan mengisi PASS atas nama reviewer lain atau berdasarkan self-review/CI.

## 3. Divisi 05 independent QA assignment (BOS → reviewer independen Divisi 05)

**Peran:** Reviewer independen Divisi 05 QA, Testing & DevOps (bukan author/lead).
**Exact SHA yang diperiksa:** `9c1c1a163edb8ac0a918317621f9ea586dd9248e` (PR #491).
**Paket:** `docs/division-06-issue243-div05-independent-qa-pack.md` (15 kriteria eksekutabel 7 kolom) + `docs/division-06-hambatan9-monitoring-audit.md` + `scripts/nexus-stage0-proof.sh`.
**Wajib dijalankan:** 15 langkah pengujian pada disposable PostgreSQL 16/18, `npm test`, exact-head CI verification, restart recovery, retry/idempotency, dead-letter, audit persistence, dashboard/NEXUS consistency (non-production), regression/error handling.
**Wajib dikembalikan per kriteria:** nomor, langkah, expected result, **actual result**, bukti test (perintah/output/run ID), PASS/FAIL, identitas reviewer, exact SHA, timestamp UTC, temuan kritis & rekomendasi. Checklist tanpa pelaksanaan test **bukan** bukti QA PASS; self-review/CI tidak menggantikan QA.

## Coordination status (factual)

- Pihak yang **belum ditunjuk**: operator read-only berwenang, reviewer independen Divisi 01, reviewer independen Divisi 05.
- Bukti yang **belum diterima**: 10 hasil operator + pencabutan token, 6 hasil Divisi 01, 15 hasil Divisi 05, dashboard/NEXUS production consistency.
- Tidak ada identitas atau persetujuan yang dikarang; Hambatan 9 tetap **BLOCKED** sampai bukti diterima.
