# Divisi 06 — Monitoring & Audit: Public Read-Only Runtime Evidence (2 January 2027)

> Issue #243 / PR #491 (`d5f9a1903e7414eca3d0c1f934e45b3d310e3b99`).
> Only **authorized public read-only endpoints** were queried. No secret, token,
> service-role key, private account data, or production mutation was used.

## 1. Verified public runtime evidence

Timestamp UTC: `2027-01-02T04:16:55Z`.

| Endpoint (public GET) | HTTP | Observed fields | Meaning |
|---|---:|---|---|
| `https://radar-ai-v2.hostless.app/api/exchanges/status` | 200 | `status=success`, `active_exchange=binance`, `exchanges.binance.mode=read-only`, `order_adapter.enabled=false`, `configured=false`, `environment=testnet`, `live_orders_supported=false`, `live_trading_enabled=false`, `ready=false` | Live Hostless safety contract intact: read-only market mode, no testnet/live order adapter active |
| `https://radar-ai-v2.hostless.app/api/ready` | 200 | `status=ready`, `storage.status=ok`, `code=null` | Hostless app ready, persistent storage healthy (no EROFS at probe time) |
| `https://zhvznjcsxrtybqcpbryu.supabase.co/rest/v1/` (publishable key) | 401 | `Secret API key required` | Private `nexus` schema is not exposed via Data API; confirms boundary, provides no task/control telemetry |

## 2. What remains NOT VERIFIABLE (requires authorized operator)

- Deployed `nexus-scheduled-worker` v15 exact source/SHA-256 parity vs canonical `76189bcd`.
- Deployed `nexus-agent-runtime` v30 byte-level digest parity vs `main` `472046ca`.
- `nexus.runtime_controls`, `cron.job`, `nexus.tasks` breakdown (pending/processing/completed/failed/retry/dead-letter), `nexus.audit_events` persistence, `worker.tick` cadence.
- Dashboard/NEXUS status consistency against production database, including brand-new session persistence.
- Three consecutive observed production `system.healthcheck` cycles with full 5-event audit chain.

Required operator: BOS-authorized read-only Supabase Management/SQL operator, executing
`docs/division-06-hambatan9-operator-execution-pack.md` (10 checks + token revocation).
Required independent human sign-off: BOS-appointed Divisi 01 Security and Divisi 05 QA
reviewers on the exact commit. Separate-session automated reviews already returned
`PASS_WITH_FINDINGS` with all locally actionable findings remediated
(`docs/division-06-independent-review-results-20261231.md`); they are **not** human sign-off.

## 3. PR #491 readiness

- Exact head `d5f9a1903e7414eca3d0c1f934e45b3d310e3b99`, OPEN / MERGEABLE, all exact-head CI checks SUCCESS.
- `git merge-tree --write-tree origin/main d5f9a19` exits **0 / zero conflicts** against latest `main` `4acade626330229fdc9ff00aad4f16afbf354b24` (post PR #517).
- Stage 0 pilot package (`docs/division-06-stage0-pilot-runbook.md`) ready: `system.healthcheck` + `observe` only, concurrency 1, Rp0, no LLM, no business/trading side effect, task metadata/audit writes only under explicit approval, 4 mandatory gates, stop/rollback. **Not executed.**
- No merge, deploy, migration, secret/RLS/permission/Kill Switch/Autonomy Stage change performed.
