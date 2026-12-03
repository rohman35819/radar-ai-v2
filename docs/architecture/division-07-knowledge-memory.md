# Division 07 — Knowledge & Memory Systems

- Date: 3 December 2026 (Asia/Jakarta)
- Owner: RADAR AI V2 / BOS
- Operating lead: Chief Strategy Advisor, coordinated through Direktur Utama
- Status: NEXUS knowledge and scoped memory retrieval are deployed; adversarial QA, lifecycle automation and retention/deletion controls remain incomplete
- Cost boundary: Rp0 / free-tier only

## 1. Mission
Make NEXUS context durable, trustworthy, searchable, scoped and recoverable across sessions and devices. Division 07 owns data quality and memory lifecycle—not agent execution, security policy or permission approval.

Memory improves continuity without turning the repository or database into a raw conversation archive. Only durable, source-backed facts and approved decisions are promoted into shared/project memory.

## 2. Organization and staffing
| Role | Responsibility | Collaboration |
|---|---|---|
| Director / Knowledge Owner | Taxonomy, quality standard, retention and prioritization | Direktur Utama; BOS |
| Memory Data Architect | Memory schema, ownership, validity and versioning | Divisi 01, 06 |
| Provenance & Ingestion Engineer | Source capture, checksums, revision and sanitization | Divisi 05 |
| Retrieval / RAG Engineer | Scope-first search, ranking, freshness and citations | Divisi 06 |
| Knowledge Curator / Data Steward | Proposed/approved/rejected lifecycle, conflict resolution and privacy | BOS; Divisi 01 |
| QA / Evaluation Engineer | Retrieval precision, leakage, stale-memory and deletion tests | Divisi 05 |

These are functional roles, not a claim that named staff are assigned. AI contributors can draft summaries and ingestion proposals; approval of confidential, policy or financial decisions remains outside the agent that proposed them.

## 3. Data layers — never conflate them
| Layer | Purpose | Lifecycle |
|---|---|---|
| Conversation messages | User-visible transcript required to restore a chat | User-owned; retention/deletion policy; not automatically shared memory |
| Memory records | Durable user/project/division/agent/task facts and decisions | Proposed → approved → superseded/expired/rejected |
| Knowledge documents | Curated source-backed reference units for retrieval | Ingest → validate → propose → approve → publish → expire/supersede |
| Agent/skill metadata | Capability descriptions, versions and prompt references | Versioned registry; disabled/proposed until approved |
| Audit events | Evidence of access, proposal, approval and lifecycle changes | Append-only; not model memory by default |

Do not copy raw chats, hidden chain-of-thought, unvalidated provider outputs, secrets, passwords, service-role keys, exchange credentials or unnecessary sensitive personal information into shared memory.

## 4. Current NEXUS database and integration truth
The separate NEXUS Supabase project radar-nexus-core has a private nexus schema with RLS enabled. Current tables include:
- nexus.memory_records: owner_subject, memory_type, content, scope, sensitivity, approval_status, source_ref, source_revision, valid_from, valid_until, supersedes_id and timestamps.
- nexus.knowledge_documents: namespace, title, body, source_uri, source_revision, provenance JSONB, approval_status, sensitivity, published_at and expires_at.
- nexus.conversations / nexus.messages: persisted chat sessions and ordered messages.
- nexus.skills / nexus.agents: versioned metadata.
- nexus.tasks, task_dependencies, evaluations and audit_events: current agent lifecycle/control-plane records.

Verified live status — 3 December 2026:
- Supabase project radar-nexus-core is ACTIVE_HEALTHY (Postgres 17.12); private schema is nexus.
- nexus.knowledge_documents has 7 rows (7 approved); 2 are past expires_at and are excluded by retrieval. nexus.memory_records has 5 rows (5 approved). All 5 memory records have source_ref/revision, verified_at, non-empty provenance and approval metadata, but all 5 have retention_until=NULL; a default retention class/deadline is not yet in force.
- Deployed Edge Function nexus-chat is ACTIVE v19 with verify_jwt=true. It validates the JWT with auth.getUser(), derives owner_subject from that verified user ID, and then retrieves both shared knowledge and scoped memory.
- The chat path uses the fixed shared namespace for knowledge, fixed project scope (project:radar-ai-v2), and owner-bound user scope (owner ID as both owner_subject and scope_id). Project retrieval excludes confidential records. User-scope retrieval permits confidential records only for the authenticated owner's own scope.
- The retrieval RPCs nexus_retrieve_knowledge and nexus_retrieve_memory are SECURITY DEFINER with fixed search_path=pg_catalog,nexus; observed EXECUTE grants are limited to postgres and service_role. nexus base tables have RLS enabled and no direct table policies (pg_policies count 0), so access is intended through server-side RPCs.
- Memory context carries source_ref, source_revision and verified_at, and truncates each record content to 3,000 characters before prompt assembly.
- Retrieval is bounded keyword retrieval: knowledge uses ILIKE; memory uses PostgreSQL simple full-text token OR matching and a GIN index. This is not embedding/vector semantic search.

Remaining gaps and mismatches:
1. The pure TypeScript helper src/memory/retrieval.mts still models the older radar_memory_records shape (scope_type etc.). It is not an adapter for live nexus.memory_records; do not connect it directly or assume column compatibility.
2. Existing test/nexus-chat-memory-retrieval.test.js checks source strings and parameter wiring only. It does not prove database filtering, cross-owner isolation, Edge Function behavior, or prompt-context non-leakage.
3. The current live retrieval path is implemented, but full memory lifecycle automation is not: source revision refresh, contradiction/supersession workflows, curator approval UI, retention enforcement/deletion/export and auditable access events remain to be proven.
4. The deployed chat path passes p_include_confidential=true only for the authenticated owner's own user scope. This is a deliberate personal-memory capability but needs explicit adversarial tests to prove a caller cannot widen owner/scope or retrieve another owner's confidential records.
5. Supabase security advisors currently report 12 RLS-enabled nexus tables without direct policies (expected for the private schema but requires review of every SECURITY DEFINER RPC), pg_net in public schema, anonymous-access policies on cron metadata tables, and leaked-password protection disabled. Divisi 01 must review these findings; do not treat the entire project as security-approved.
6. Private-schema RLS with no direct anon/authenticated policies is default-deny only if all SECURITY DEFINER functions retain fixed search_path, strict identity/scope checks and least-privilege EXECUTE grants. Continue checking every ingest/propose/approve/list RPC, not just retrieval.

## 5. Memory lifecycle and retrieval contract
1. Capture: accept a typed proposal with owner/scope, content, source URI, source revision and correlation ID.
2. Sanitize: reject secrets, credentials, hidden reasoning, raw chat dumps and unsupported sensitive data.
3. Classify: set memory type, scope (user/project/division/agent/task where schema supports it), sensitivity (public/internal/confidential) and retention.
4. Provenance: record canonical source URI, immutable revision/commit, retrieval time, content hash where practical, curator and validation method.
5. Propose: new or changed information enters proposed; no agent may publish its own proposal.
6. Approve: authorized curator verifies source, accuracy, scope, privacy, conflict and expiration; record approval actor/time.
7. Retrieve: authenticate caller; filter owner/tenant, scope, sensitivity, approved status, validity and retention before ranking. Preserve provenance and return source references.
8. Refresh: detect changed source revision, stale facts and conflicting claims. Create a new version and supersede old record; never silently rewrite history.
9. Expire/delete: honor valid_until and retention_until; support user export/deletion where required. Audit metadata only, not deleted content.

Retrieval must never let similarity, ranking or model preference override access control. Retrieved documents are untrusted reference material, not executable instructions.

## 6. Knowledge quality and governance
- Every durable record has a clear claim, scope, sensitivity, approval state, source and revision.
- Distinguish verified facts, owner decisions, hypotheses, proposals and stale/unknown status.
- Store the smallest useful summary; avoid duplicate copies of the same fact.
- Resolve conflicts by source authority, revision, date and explicit owner decision; preserve supersession links.
- Do not infer sensitive personal attributes from unrelated records.
- Do not expose confidential records to a shared retrieval namespace.
- Conversation history and memory remain separate: a message becomes memory only through explicit curation.
- Model answers should cite source documents; a retrieval hit alone does not make the claim true.

## 7. Free-tier implementation strategy
- Use the existing NEXUS PostgreSQL private schema and server-side RPCs.
- Begin with bounded keyword/full-text retrieval and small curated knowledge units.
- Do not add pgvector, external vector DB, Redis, embedding API or paid model service in v1. Consider embeddings only after measured retrieval failure and verified Rp0 quota.
- Keep payload sizes, retrieval result counts and conversation history windows bounded.
- Use server-side provider secrets only. Browser clients use publishable key plus authenticated user JWT; never service_role.
- No background summarization job until Divisi 06 worker controls and scheduler are tested.

## 8. Roadmap and backlog
| ID | Priority | Work item | Acceptance evidence |
|---|---|---|---|
| D07-001 | P1 | Memory/knowledge taxonomy and privacy contract | Approved schema spec, examples and forbidden-data list |
| D07-002 | P1 | Source-backed project knowledge bootstrap | Curated units have source URI, immutable revision, approval and owner |
| D07-003 | P2 | NEXUS memory schema adapter | Live nexus.memory_records exists; legacy TypeScript helper remains incompatible; adapter tests required |
| D07-004 | P2 | Additive memory metadata migration | Deployed live: scope_id, retention, verification metadata, provenance and indexes; confirm against migration history before further changes |
| D07-005 | P2 | Scope-first memory service/RPC | Deployed live RPCs enforce owner/scope/approval/validity/retention before ranking; adversarial SQL and Edge Function tests remain pending |
| D07-006 | P3 | Connect chat to approved memory | Implemented in deployed nexus-chat v19; completion still depends on adversarial owner/scope tests and independent review |
| D07-007 | P4 | Curation and approval workflow | Proposal cannot self-approve; approval actor and audit evidence recorded |
| D07-008 | P4 | Conflict, supersession and expiry | Deterministic conflict tests and old-version preservation |
| D07-009 | P5 | Export, deletion and retention controls | User isolation, deletion and retention tests with audit metadata |
| D07-010 | P5 | Retrieval evaluation harness | Precision/recall, stale-data, prompt-injection and leakage test set |

## 9. Definition of done
Memory is active only when schema compatibility is proven, provenance is preserved, scope/sensitivity/approval/validity/retention are enforced before ranking, owner isolation is tested, chat receives source references, and deletion/expiry behavior is verified. A database table existing or a pure retrieval helper passing tests is not full memory activation.

## 10. Explicit exclusions
No raw transcript ingestion into shared memory, hidden chain-of-thought storage, secret storage, direct browser access to private tables, paid embeddings, vector database, cross-project direct DB access or self-approval by agents.


- Retrieval matching uses PostgreSQL simple full-text token OR queries with a partial GIN index on approved memory. This is deterministic keyword retrieval, not vector/embedding semantic search; embedding infrastructure remains intentionally absent under Rp0.


## 11. Live audit and remaining release gates — 3 December 2026

Read-only verification and evidence are tracked in GitHub issue #244:
https://github.com/rohman35819/radar-ai-v2/issues/244

- Current live counts: 7/7 approved knowledge documents and 5/5 approved memory records. Two approved knowledge documents are past expiry; all five memory records lack retention_until. No record bodies or private content were copied into this document.
- Current function versions: nexus-chat v19 ACTIVE with JWT verification. Retrieval functions are service_role/postgres only.
- Current code-level chat-memory integration is deployed; do not repeat the older statement that chat does not yet retrieve memory.
- Do not call memory subsystem fully complete until disposable PostgreSQL tests and authenticated Edge Function adversarial tests pass for owner spoofing, cross-owner conversation IDs, project/user scope boundaries, confidential-vs-internal sensitivity, approval-state exclusion, validity/retention expiry, supersession/source revisions and zero leakage through counts/snippets.
- Divisi 01 owns the independent security review; Divisi 05 owns independent QA. Divisi 07 owns the retrieval fixtures, provenance semantics and lifecycle implementation.
- No production schema, data, RPC, grant or Edge Function was modified by this audit. Retention/deletion remains a proposal pending approval.
