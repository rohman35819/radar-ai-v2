#!/usr/bin/env bash
# Divisi 06 / Issue #243 — READ-ONLY operator verification template.
# Prepared for authorized BOS operator. NOT EXECUTED by this agent.
# Never paste secret/token/service-role key into chat, Git, issue, PR or logs.
#
# Usage (operator only):
#   read -rs SUPABASE_MGMT_TOKEN
#   export SUPABASE_MGMT_TOKEN SUPABASE_PROJECT_REF=zhvznjcsxrtybqcpbryu
#   # optional: export NEXUS_VERIFY_PG_URL='postgresql://...' (read-only role)
#   # optional: export NEXUS_EXPORTED_SCHEDULED=/path/to/exported/index.ts
#   # optional: export NEXUS_EXPORTED_RUNTIME=/path/to/exported/runtime/index.ts
#   bash scripts/nexus-final-verification-operator-template.sh > /secure/path/evidence.txt
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_BASE="https://api.supabase.com/v1"

if [[ "${SUPABASE_PROJECT_REF:-}" != "zhvznjcsxrtybqcpbryu" ]]; then
  echo "REFUSED: SUPABASE_PROJECT_REF must be zhvznjcsxrtybqcpbryu (got: ${SUPABASE_PROJECT_REF:-unset})" >&2
  exit 2
fi
if [[ -z "${SUPABASE_MGMT_TOKEN:-}" ]]; then
  echo "REFUSED: SUPABASE_MGMT_TOKEN unset. Operator must inject read-only token via 'read -rs' (never argv/chat)." >&2
  exit 2
fi
if [[ "${NEXUS_VERIFY_ALLOW_REMOTE:-0}" != "1" ]]; then
  echo "REFUSED: set NEXUS_VERIFY_ALLOW_REMOTE=1 explicitly after confirming read-only token scope." >&2
  exit 2
fi

echo "=== Divisi 06 final verification (READ-ONLY) ==="
echo "commit=0c27deecffff72d8baae33575da6137cbf363816"
echo "project=$SUPABASE_PROJECT_REF"
echo "started_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "NOTE: token value is never printed or stored."

mgmt_get() {
  local path="$1"
  curl -fsS --max-time 20 --request GET \
    -H "Authorization: Bearer ${SUPABASE_MGMT_TOKEN}" \
    -H "Accept: application/json" \
    "${API_BASE}${path}"
}

echo "--- row 2: nexus-scheduled-worker metadata (expected v15, verify_jwt=false) ---"
mgmt_get "/projects/${SUPABASE_PROJECT_REF}/functions/nexus-scheduled-worker" || echo "NOT VERIFIABLE (endpoint/scope unavailable; use Dashboard Version History)"

echo "--- row 4: nexus-agent-runtime metadata (expected v30, verify_jwt=true) ---"
mgmt_get "/projects/${SUPABASE_PROJECT_REF}/functions/nexus-agent-runtime" || echo "NOT VERIFIABLE (endpoint/scope unavailable; use Dashboard Version History)"

echo "--- row 3: scheduled-worker source digest/diff (if exported by operator) ---"
if [[ -n "${NEXUS_EXPORTED_SCHEDULED:-}" && -f "${NEXUS_EXPORTED_SCHEDULED}" ]]; then
  sha256sum "${NEXUS_EXPORTED_SCHEDULED}"
  diff -u "${REPO}/supabase/functions/nexus-scheduled-worker/index.ts" "${NEXUS_EXPORTED_SCHEDULED}" || true
else
  echo "NOT VERIFIABLE (export deployed source via Dashboard Version History; then set NEXUS_EXPORTED_SCHEDULED)"
fi

echo "--- row 5: agent-runtime source digest/diff (if exported by operator) ---"
if [[ -n "${NEXUS_EXPORTED_RUNTIME:-}" && -f "${NEXUS_EXPORTED_RUNTIME}" ]]; then
  sha256sum "${NEXUS_EXPORTED_RUNTIME}" "${REPO}/supabase/functions/_shared/neurales/index.mjs"
  diff -u <(git -C "$REPO" show main:supabase/functions/nexus-agent-runtime/index.ts) "${NEXUS_EXPORTED_RUNTIME}" || true
else
  echo "NOT VERIFIABLE (export deployed source via Dashboard Version History; then set NEXUS_EXPORTED_RUNTIME)"
fi

echo "--- rows 6-9: read-only SQL (if operator supplied a read-only PG URL) ---"
if [[ -n "${NEXUS_VERIFY_PG_URL:-}" ]]; then
  psql -v ON_ERROR_STOP=1 "$NEXUS_VERIFY_PG_URL" <<'SQL'
begin transaction read only;
select '3.1' as step, row_to_json(t) from nexus.runtime_controls t where id = true;
select '3.2' as step, jobid, jobname, schedule, active from cron.job where jobname = 'nexus-edge-worker-tick';
select '3.3' as step, status, task_type, count(*),
       count(*) filter (where attempt_count > 0) as retried
  from nexus.tasks group by status, task_type order by status, task_type;
select '3.4' as step, status,
       count(*) filter (where lease_expires_at > clock_timestamp()) as active,
       count(*) filter (where lease_expires_at <= clock_timestamp()) as expired
  from nexus.tasks where status in ('claimed','running') group by status;
select '3.5' as step, created_at, action, outcome, entity_id, actor_id
  from nexus.audit_events
 where action in ('task.enqueue','task.claim','task.start','task.heartbeat','task.finish','worker.tick',
                  'task.lease_expired','task.deadline_expired','task.finish.denied','task.cancel',
                  'runtime_controls.update','worker_token.rotate')
 order by created_at desc limit 50;
select '3.6' as step, enabled, created_by, created_at, updated_at, left(token_hash, 8) as hash_prefix
  from nexus.worker_tokens where id = true;
select 'counts' as step, (select count(*) from nexus.tasks) as tasks,
       (select count(*) from nexus.audit_events) as audits,
       (select count(*) from nexus.runtime_controls) as controls;
rollback;
SQL
else
  echo "NOT VERIFIABLE (set NEXUS_VERIFY_PG_URL for read-only SQL role; or run exact queries in Supabase SQL Editor)"
fi

echo "--- rows 1 and 10: token scope / revocation (operator records outside this script) ---"
echo "row1_verdict=NOT VERIFIABLE | timestamp_utc=_fill_ | evidence=token name + scope summary (NO value)"
echo "row10_verdict=NOT VERIFIABLE | timestamp_utc=_fill_ | evidence=revocation timestamp + operator role"
echo "finished_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "REMINDER: revoke the read-only Management token in Supabase Dashboard and record revocation UTC."
