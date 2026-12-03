# DIVISION 07 — KNOWLEDGE & MEMORY SYSTEMS

**Status:** Charter plus deployed NEXUS knowledge and owner-scoped memory retrieval; adversarial QA and full lifecycle controls remain incomplete.  
**Owner:** Executive Office / Chief AI Officer. **Lead domain:** Knowledge and memory.



## Current live implementation — 3 December 2026

- Supabase project radar-nexus-core is ACTIVE_HEALTHY; live schema is private `nexus`.
- `nexus.knowledge_documents`: 7 records, all approved. `nexus.memory_records`: 5 records, all approved.
- Deployed `nexus-chat` v19 is ACTIVE with JWT verification. It derives the owner from `auth.getUser()`, retrieves shared knowledge from a fixed namespace, and retrieves project + authenticated-owner user memory through server-side RPCs.
- `nexus_retrieve_knowledge` and `nexus_retrieve_memory` are SECURITY DEFINER with fixed search_path and EXECUTE observed only for postgres/service_role. Memory filtering applies owner, scope/scope_id, approval, validity, retention and sensitivity before ranking.
- User-scope confidential memory is only included for the authenticated owner's own scope; project memory excludes confidential records. This behavior still needs adversarial tests.
- Retrieval is keyword/full-text (ILIKE + PostgreSQL simple tsvector/GIN), not embedding/vector semantic search. No paid embedding service or vector database is in use.
- The pure helper `src/memory/retrieval.mts` still models legacy `radar_memory_records` fields and is not the live `nexus.memory_records` adapter.
- Current test `test/nexus-chat-memory-retrieval.test.js` verifies source-string wiring only; it is not proof of database authorization or cross-owner isolation.
- Supabase security advisors report 12 RLS-enabled nexus tables without direct policies (private schema design; all privileged RPCs still require review), pg_net in public, anonymous-access policies on cron metadata, and leaked-password protection disabled. Divisi 01 must review.

**Implementation status:** D07-N0 taxonomy/architecture is documented; D07-N2 relational/full-text retrieval and the NEXUS chat retrieval path are deployed; D07-N3 is partially implemented. D07-N4 continuous curation/learning, approval workflow, source refresh, contradiction/supersession, retention/deletion/export and adversarial evaluation are not complete.

Evidence and current backlog: [issue #244](https://github.com/rohman35819/radar-ai-v2/issues/244).

## Mission
Give RADAR AI NEXUS reliable, durable, attributable knowledge across sessions and agents. Preserve decisions and validated learning without turning chat transcripts, hidden reasoning or unreviewed model output into canonical truth.

## Responsibilities
1. Knowledge taxonomy and canonical record schemas.
2. Decision memory, task outcomes, project facts, technical knowledge and versioned skills.
3. Provenance: source URI/ref, revision/hash, observed time, author/agent, extraction method and confidence.
4. Lifecycle: proposed, reviewed, approved, rejected, superseded, expired and revoked.
5. Scope and sensitivity labels; retrieval authorization before ranking.
6. Deduplication, conflict detection, temporal validity and supersession.
7. Retrieval interfaces and evaluation datasets; coordinate model/provider use with Divisi 04.
8. Backup/restore, retention, deletion and integrity evidence with Divisi 01.

## Canonical record classes
- Decision: approved choice, rationale summary, approver, effective date, scope, supersedes.
- Knowledge: claim, source provenance, revision, validity interval, confidence and review state.
- Skill: executable or procedural capability, version, owner, prerequisites, allowed tools and tests.
- Task outcome: task ID, objective, artifact refs, tests, review result and follow-up.
- Evaluation: benchmark case, model/agent version, rubric, result and regression link.
- Memory pointer: reference to source artifact; do not duplicate sensitive source payloads.

## Non-negotiable data rules
- Never store credentials, API keys, tokens, raw exchange secrets, private keys, or unrelated sensitive personal data.
- Never store raw conversation transcripts, hidden chain-of-thought, routine prompts/responses or private reasoning logs.
- Store concise decision/rationale summaries and verifiable outputs only.
- Unmerged PRs and model suggestions are proposals, not approved project facts.
- Every factual record must carry provenance and status; unsupported claims cannot be promoted.
- Apply tenant/agent/division/sensitivity access filters before retrieval ranking.
- Conflicts remain visible; newest timestamp alone does not make a record authoritative.
- Respect retention/deletion policy and preserve audit evidence without retaining deleted sensitive payloads.

## Retrieval and learning pipeline
Capture candidate → validate schema/provenance → classify sensitivity/scope → deduplicate/conflict-check → domain review → approve/reject → index → authorization filter → retrieve with citations → verify against current source → record feedback/evaluation.
Model-generated knowledge is never auto-approved. External models may propose or critique; Divisi 04 evaluates model outputs, Divisi 05 checks reproducibility, Divisi 01 checks privacy/security, BOS retains reserved policy approvals.

## Staged roadmap and acceptance criteria
### D07-N0 — Taxonomy and schemas
Define record schemas, provenance requirements, lifecycle transitions, scope/sensitivity model and retention proposal.
Accept when invalid/missing provenance and illegal transitions fail validation; examples cover decisions, skills, task outcomes and evaluations.

### D07-N1 — Curated repository knowledge
Curate approved project decisions and technical records in version-controlled Markdown/JSON; no new service or paid vector database.
Accept when every record links to a source/revision, carries approval status and has an owner/review date.

### D07-N2 — PostgreSQL retrieval design
Relational storage and bounded PostgreSQL keyword/full-text retrieval are deployed in the existing NEXUS private schema. No new DB, Redis or vector service is authorized.
Remaining acceptance: adversarial authorization-before-ranking, stale/superseded filtering, conflict, deletion/retention and restore tests.

### D07-N3 — Memory adapter and evaluation
Owner-scoped project/user memory retrieval is connected to deployed nexus-chat v19 through server-side RPCs. The legacy TypeScript helper remains schema-incompatible and must not be wired directly.
Accept only after provenance-preserving round trips, role isolation, adversarial retrieval tests and benchmarked precision/recall; distinguish deployed retrieval from a fully governed memory lifecycle.

### D07-N4 — Continuous learning loop
Capture feedback and benchmark regressions; curate skill/knowledge updates through review. No automatic model-weight changes.
Accept when every promoted change is traceable, reversible and tested against a fixed regression set.

### D07-N5 — Model ownership research
Only Divisi 04-led feasibility study for licensed open-weight model fine-tuning/distillation after dataset licensing, compute, privacy, benchmark and cost review. This is not implied by RAG or memory.

## KPIs
Provenance completeness 100%; unauthorized retrieval zero; stale/superseded retrieval rate; duplicate/conflict rate; retrieval precision/recall; decision recovery time; regression rate after knowledge updates; backup restore success; Rp0 operating cost.

## First backlog
- D07-001: reconcile current deployed memory/knowledge implementation with repository docs; issue #244 tracks the live audit.
- D07-002: verify canonical source/revision and approval metadata for the existing 7 knowledge + 5 memory records without copying private bodies into GitHub.
- D07-003: add disposable PostgreSQL tests for owner/scope/sensitivity/approval/validity/retention filtering before ranking.
- D07-004: add authenticated Edge Function tests for owner spoofing, cross-owner conversation IDs and confidential-scope boundaries with Divisi 01/05.
- D07-005: align or retire the legacy TypeScript retrieval helper; do not assume it matches live nexus.memory_records.
- D07-006: implement source refresh, supersession/conflict, curator approval, retention/export/deletion and fixed capability benchmark only after security/QA gates.

## Handoff format
Record ID, class, claim/summary, source ref+revision, scope, sensitivity, validity, status, confidence, owner, reviewer, created/updated time, supersedes and retention class. Never store hidden reasoning.


Current live audit and code/doc reconciliation are also tracked on branch `docs/division07-live-memory-reconcile-20261203`; branch is documentation-only and has not been merged or deployed.
