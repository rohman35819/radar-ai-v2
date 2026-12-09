# Paper worker fault-injection handoff — 9 December 2026

## Scope
Continuation of P0 issue #315 only. This change is a test/code-hardening slice on a branch based on `develop`; it does not activate Paper Trading.

## Findings
- Canonical Paper ledger implementation is in PR #343, merged to `develop` as `4dbc4d57a16f18709d2de431c8ed7be38a192d92`.
- PR #343 includes atomic cycle envelope, engine-derived fills, SQL lease/fencing checks, RLS/privilege checks, restart recovery and PostgreSQL smoke coverage.
- A remaining correctness gap was found in `src/paper/task-runner.mts`: return values from task finalization were ignored. In particular, the runner could report `completed` even when the task lease/fencing check rejected finalization after the durable ledger commit.
- Main and develop are materially diverged (comparison observed: main 192 commits ahead and develop 52 commits ahead). Do not bulk-merge develop to main; any eventual release must be a narrow forward-port after review.

## Changes in this slice
- Added a safe finalization wrapper that treats thrown/rejected finish RPCs as failure.
- A durable commit whose task finalization is rejected is reported as failure with its committed revision; the next delivery can reconcile by reading the committed cycle and finalize as replay without repeating execution.
- Added fault-injection coverage for runtime pause/kill switch, stale start fencing, heartbeat loss, atomic commit failure before write, task finalization loss after commit, replay recovery, and concurrent duplicate ticks.
- Existing sequential replay, stale signal, expired lease, partial-commit and engine/accounting tests remain in place.

## Verification status
- Branch: `feat/paper-worker-fault-matrix-20261209`
- Code commit: `554224b0a006edbf43712823e724da7b97145c11`
- Test commit: `c4498ad06305bfedd80c3b37673634f1623ea241`
- Exact-head CI/security: pending.
- Independent Divisi 01 Security and Divisi 05 QA review: pending.
- Production migration/deployment/worker flag/capability changes: none.
- `paper_trade=false`, `execute_trade=false`, `withdraw=false`; live orders and withdrawals remain OFF.
- Budget remains Rp0; no exchange API call or Testnet/live order.

## Next
1. Run exact-head Node, strict TypeScript, Deno Edge, Python, disposable PostgreSQL, Gitleaks, Trivy and branch-source checks.
2. Obtain independent Security and QA review.
3. Only after review, decide whether to forward-port a narrow release patch to main. Production activation requires separate explicit BOS approval.


## Audit failure isolation follow-up — 9 Dec 2026
- Additional finding: audit persistence could throw after task finalization and enter the execution catch path, incorrectly attempting a second `finish(false)` against an already finalized task.
- `PaperTaskRunner.audit()` now attempts both remote and local audit writes independently, returns a health boolean, and does not throw into transaction control flow. Completed/replayed/no-action/denied/failure results surface `AUDIT_WRITE_FAILED` without reversing an already committed/finalized cycle.
- Added fault tests for audit RPC failure after commit and a thrown task-finalization RPC followed by replay recovery.
- Follow-up code/test commits: 3add8629f07e2af39c53de8a012f580c5f5cfd70 / fe01c35792c82fbd03e1af11de59407943b702e0. Exact-head CI pending.


- Final review follow-up: all task finalization call sites (task-type denial, expired lease, prior risk denial, partial-commit detection, malformed signal, heartbeat rejection, replay, no-op, execution success/failure) now route through the exception-safe `finalize()` wrapper and expose `TASK_FINALIZE_REJECTED` when rejected. Added preflight rejection tests for malformed signal, expired lease and disallowed task type. Commits 8bf1597ce740e84709e320c40c2e45497fcd6a09 / 013525d314cac13ecf8154be400de32959d38f87; CI pending.
