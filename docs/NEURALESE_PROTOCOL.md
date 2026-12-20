# NEURALESE — RADAR AI Agent Communication Protocol

**Status:** BOS-approved interim internal communication standard (architecture decision); runtime adoption pending. Protocol version: v0.1  
**Scope:** Machine-to-machine messages between NEXUS, registered agents, workers, and services.  
**Human interface:** Indonesian remains the default language for BOS-facing reports.

## 1. Purpose and limits

## 0. Architecture decision

BOS has directed that NEURALESE v0.1 be the default target protocol for all internal RADAR AI V2 machine-to-machine communication: NEXUS, registered AI agents, sub-agents, workers, and internal services. Indonesian remains the BOS-facing language; NEXUS is responsible for the human-readable translation boundary. New internal integrations should implement this contract unless a documented compatibility constraint requires an adapter. The protocol is intentionally replaceable through versioned adapters if a demonstrably smaller, faster, safer alternative is validated.

This is an architecture decision, not evidence of runtime rollout. Existing agents/services are not considered NEURALESE-capable until their encoder/decoder, schema validation, authenticated routing, and integration tests are implemented. No global agent migration, deployment, database permission change, autonomy-stage change, or trading-control change is implied by this decision.



NEURALESE is RADAR AI's compact, typed message envelope. It is intended to reduce repetitive natural-language framing, make routing and validation deterministic, and provide consistent acknowledgements and error reporting.

NEURALESE is not a model-native latent language, does not make an AI communicate outside the application's transport, and does not guarantee lower end-to-end latency. Benefits must be measured against the current JSON/API payloads. Use UTF-8 JSON initially; do not invent an opaque encoding that is hard to inspect or secure.

## 2. Canonical envelope

Use minified JSON on internal transports. The following keys are mandatory unless marked optional:

```json
{"v":"N1","id":"<message-id>","ts":"<ISO-8601 UTC>","src":"<agent-id>","dst":"<agent-id|service>","kind":"REQ|RES|EVT|ACK|ERR","op":"<operation-code>","cid":"<correlation-id>","body":{}}
```

Optional keys:
- `ttl_ms`: expiry budget; reject expired requests.
- `seq`: monotonically increasing sequence within a stream.
- `trace`: distributed trace identifier.
- `idem`: idempotency key for retry-safe operations.
- `authz`: reference to a server-validated authorization context; never put secrets or bearer tokens in the message body.

## 3. Message kinds

| Kind | Meaning |
|---|---|
| REQ | Request an operation |
| RES | Return a successful result |
| EVT | Publish an event; no response implied |
| ACK | Confirm receipt/acceptance, not completion |
| ERR | Return a structured failure |

An ACK must not be treated as task completion. Long-running work returns an ACK with a task reference, then emits a final RES or ERR.

## 4. Standard operation codes

| Code | Meaning |
|---|---|
| SYS.PING | Health/availability probe |
| SYS.STATUS | Read service or agent status |
| AGENT.DISCOVER | Find eligible registered agents |
| AGENT.ROUTE | Request routing decision |
| TASK.SUBMIT | Submit a durable task |
| TASK.CLAIM | Claim an eligible task |
| TASK.PROGRESS | Report task progress |
| TASK.COMPLETE | Mark task completed with evidence |
| TASK.FAIL | Report task failure |
| MEM.READ | Retrieve authorized shared knowledge |
| MEM.WRITE | Propose a knowledge record |
| AUDIT.APPEND | Append an audit event |

Operation authorization must be enforced by the receiving service, not trusted from `src` or a user-supplied field.

## 5. Payload conventions

- Use stable agent IDs, task IDs, and schema-versioned payloads.
- Use numeric values for quantities and explicit units in field names (for example, `spread_bps`, `latency_ms`).
- Use UTC timestamps in ISO-8601 format.
- Include `status`, `reason_code`, and `evidence_ref` for operational results where applicable.
- Keep payloads small; large artifacts belong in approved object/database storage and are referenced by an authorized ID.
- Unknown major versions or unknown required fields must be rejected. Optional unknown fields may be ignored.

## 6. Safety and governance

1. NEURALESE does not grant permissions or bypass RLS, service authorization, approval gates, Kill Switch, autonomy stage, or audit logging.
2. Never include API keys, passwords, access tokens, private exchange credentials, or raw secrets.
3. Trading-related messages remain advisory/paper-only unless separately authorized by existing controls. This protocol does not activate paper trading, live execution, order submission, or withdrawals.
4. Every task submission and state transition must retain idempotency, ownership checks, and an audit trail.
5. Validate sender identity at the transport/authentication layer; do not trust a claimed `src`.
6. Errors use stable codes and safe details; do not leak stack traces or secrets.

## 7. Example

```json
{"v":"N1","id":"m-1042","ts":"2026-12-21T00:00:00Z","src":"nexus","dst":"quant-agent","kind":"REQ","op":"SYS.STATUS","cid":"c-88","ttl_ms":3000,"body":{"scope":"health"}}
{"v":"N1","id":"m-1043","ts":"2026-12-21T00:00:00Z","src":"quant-agent","dst":"nexus","kind":"RES","op":"SYS.STATUS","cid":"c-88","body":{"state":"available","worker_verified":false}}
```

## 8. Adoption plan

- **Phase 0 — Decision/specification:** BOS-approved interim standard; this document records the contract. No runtime changes are implied.
- **Phase 1 — Library and tests:** implement encoder, decoder, schema validation, size limits, version handling, and golden tests in the shared agent-platform package.
- **Phase 2 — One-way pilot:** NEXUS sends a read-only status request to one registered agent; compare correctness, payload size, and latency against the existing path.
- **Phase 3 — Queue integration:** adopt for task submit/ack/progress/result with idempotency and audit verification.
- **Phase 4 — Wider rollout:** migrate other divisions only after compatibility, security, and performance tests pass.

## 9. Acceptance criteria

NEURALESE is considered adopted by a component only when its implementation and tests demonstrate:
- schema validation and version rejection;
- authenticated sender and authorized receiver;
- correlation IDs and idempotent retries;
- bounded payload size and TTL handling;
- complete audit trail;
- no secret leakage;
- measured payload/latency comparison with the prior protocol.

**Important:** This decision and documentation alone do not mean agents currently communicate using NEURALESE. Runtime adoption must be implemented and tested component by component.
