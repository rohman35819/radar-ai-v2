#!/usr/bin/env bash
# DISPOSABLE Stage 0 worker-path proof runner — Divisi 06 / Issue #243.
# Never target production. Hard refusal for any non-local PostgreSQL endpoint.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="${TMPDIR:-/data/data/com.termux/files/usr/tmp/opencode}/nexus-stage0-proof-$$"
mkdir -p "$TMP"
trap 'rm -rf "$TMP"' EXIT

: "${PGHOST:=127.0.0.1}"
: "${PGPORT:=55432}"
: "${PGUSER:=radar_test}"
: "${PGDATABASE:=radar_test}"
export PGHOST PGPORT PGUSER PGDATABASE

case "$PGHOST" in
  127.0.0.1|localhost|/var/run/postgresql) ;;
  *) echo "REFUSED: Stage 0 proof runner may only target a local disposable PostgreSQL instance (got PGHOST=$PGHOST)" >&2; exit 2 ;;
esac
if [[ "${NEXUS_PROOF_ALLOW_REMOTE:-0}" == "1" ]]; then
  echo "REFUSED: remote proof execution is not permitted" >&2
  exit 2
fi

psql_q() { psql -v ON_ERROR_STOP=1 -q -f "$1"; }
STEP=0
step() { STEP=$((STEP+1)); echo "[$STEP] $1"; }

if [[ "${NEXUS_PROOF_APPLY_CHAIN:-0}" == "1" ]]; then
  step "Apply canonical NEXUS chain 0001..0007 with smoke checks"
  while IFS='|' read -r migration smoke; do
    [[ -z "$migration" ]] && continue
    psql_q "$REPO/$migration"
    [[ -n "$smoke" ]] && psql_q "$REPO/$smoke"
  done <<'CHAIN'
supabase/nexus-migrations/20261127_0001_nexus_private_foundation.sql|supabase/nexus-migrations/tests/20261127_0001_nexus_private_foundation_smoke.sql
supabase/nexus-migrations/20261127_0002_nexus_learning_engine_v1.sql|supabase/nexus-migrations/tests/20261127_0002_nexus_learning_engine_smoke.sql
supabase/nexus-migrations/20261127_0003_nexus_agent_runtime_queue_v1.sql|supabase/nexus-migrations/tests/20261127_0003_nexus_agent_runtime_queue_smoke.sql
supabase/nexus-migrations/20261128_0002_nexus_chat_rpc.sql|supabase/nexus-migrations/tests/20261128_0004_nexus_chat_rpc_smoke.sql
supabase/nexus-migrations/20261128_0003_nexus_chat_history_rpc_v1.sql|supabase/nexus-migrations/tests/20261128_0005_nexus_chat_history_smoke.sql
supabase/nexus-migrations/20261128_0004_nexus_runtime_controls_memory_adapter.sql|supabase/nexus-migrations/tests/20261128_0004_nexus_runtime_controls_memory_adapter_smoke.sql
supabase/nexus-migrations/20261128_0005_nexus_worker_token_validation.sql|supabase/nexus-migrations/tests/20261128_0005_nexus_worker_token_validation_smoke.sql
supabase/nexus-migrations/20261128_0006_nexus_sql_worker_tick.sql|supabase/nexus-migrations/tests/20261128_0006_nexus_sql_worker_tick_smoke.sql
supabase/nexus-migrations/20261204_0007_nexus_worker_lifecycle_edge_scheduler.sql|supabase/nexus-migrations/tests/20261204_0007_nexus_worker_lifecycle_smoke.sql
supabase/nexus-migrations/20261204_0008_nexus_quant_agent_dispatch.sql|supabase/nexus-migrations/tests/20261204_0008_nexus_quant_agent_dispatch_smoke.sql
CHAIN
fi

step "Stage 0 controls, 3 observed cycles, idempotency, fencing, lease recovery, kill switch/pause (session 1)"
psql_q "$REPO/supabase/nexus-migrations/tests/20261223_stage0_healthcheck_proof.sql"

step "Concurrent two-session claim race on one queued healthcheck"
psql -v ON_ERROR_STOP=1 -q -c "insert into nexus.tasks(task_type,requested_by,autonomy_stage,idempotency_key,max_attempts,priority) values('system.healthcheck','div06-stage0-race','observe','stage0-proof-concurrent-race',1,55) on conflict (requested_by,idempotency_key) do nothing;"
psql -v ON_ERROR_STOP=1 -q -tAc "select 'x' from public.nexus_claim_task('stage0-race-a',90)" > "$TMP/claim-a.txt" 2>"$TMP/err-a.txt" &
PID_A=$!
psql -v ON_ERROR_STOP=1 -q -tAc "select 'x' from public.nexus_claim_task('stage0-race-b',90)" > "$TMP/claim-b.txt" 2>"$TMP/err-b.txt" &
PID_B=$!
wait "$PID_A"; RC_A=$?
wait "$PID_B"; RC_B=$?
CLAIMS=$(( $(grep -c '^x$' "$TMP/claim-a.txt" || true) + $(grep -c '^x$' "$TMP/claim-b.txt" || true) ))
if [[ "$RC_A" -ne 0 || "$RC_B" -ne 0 || "$CLAIMS" -ne 1 ]]; then
  echo "CONCURRENCY RACE FAILED: rc_a=$RC_A rc_b=$RC_B claims=$CLAIMS" >&2
  cat "$TMP/err-a.txt" "$TMP/err-b.txt" >&2
  exit 1
fi
echo "race_result=1 claim out of 2 concurrent sessions"
psql -v ON_ERROR_STOP=1 -q -c "do \$\$ declare v nexus.tasks%rowtype; begin select * into v from nexus.tasks where idempotency_key='stage0-proof-concurrent-race'; if v.status<>'claimed' or v.attempt_count<>1 or v.fencing_token<>1 then raise exception 'race task state invalid'; end if; update nexus.tasks set lease_expires_at=clock_timestamp()-interval '1 second' where id=v.id; perform public.nexus_claim_task('stage0-race-recovery',90); if (select status from nexus.tasks where id=v.id)<>'dead_letter' then raise exception 'race task lease expiry not recovered'; end if; end \$\$;"

if [[ -n "${NEXUS_PROOF_PG_CTL:-}" && -n "${NEXUS_PROOF_PGDATA:-}" ]]; then
  step "Real PostgreSQL restart between worker sessions"
  "$NEXUS_PROOF_PG_CTL" -D "$NEXUS_PROOF_PGDATA" -o "-p $PGPORT -k ${NEXUS_PROOF_PGSOCKDIR:-$TMP}" -l "$TMP/pg-restart.log" restart
  pg_isready -h "$PGHOST" -p "$PGPORT"
fi

step "Restart/session recovery, stale-fencing rejection, final Stage 0 assertions (NEW session 2)"
psql_q "$REPO/supabase/nexus-migrations/tests/20261223_stage0_restart_recovery.sql"

step "Additive cancellation, fencing, error sanitization and privilege smoke"
psql_q "$REPO/supabase/nexus-migrations/20261223_0025_nexus_task_cancellation.sql"
psql_q "$REPO/supabase/nexus-migrations/tests/20261223_0025_nexus_task_cancellation_smoke.sql"

step "Additive dependency satisfaction gate and cycle prevention smoke"
psql_q "$REPO/supabase/nexus-migrations/20261225_0026_nexus_dependency_gate.sql"
psql_q "$REPO/supabase/nexus-migrations/tests/20261225_0026_nexus_dependency_gate_smoke.sql"

step "Hambatan 9 monitoring/audit smoke (task.enqueue, owner scoping, failure summary)"
psql_q "$REPO/supabase/nexus-migrations/20261226_0027_nexus_monitoring_audit.sql"
psql_q "$REPO/supabase/nexus-migrations/tests/20261226_0027_nexus_monitoring_audit_smoke.sql"

step "Hambatan 9 append-only audit invariant smoke"
psql_q "$REPO/supabase/nexus-migrations/20261227_0028_nexus_audit_append_only.sql"
psql_q "$REPO/supabase/nexus-migrations/tests/20261227_0028_nexus_audit_append_only_smoke.sql"

step "Evidence summary"
psql -v ON_ERROR_STOP=1 -c "select action, outcome, count(*) from nexus.audit_events where actor_id like 'stage0-%' group by 1,2 order by 1,2;"
psql -v ON_ERROR_STOP=1 -c "select task_type, status, count(*) from nexus.tasks where requested_by like 'div06-stage0-%' group by 1,2 order by 1,2;"
echo "STAGE0_PROOF_PASS steps=$STEP"
