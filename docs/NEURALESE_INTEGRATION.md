# NEURALESE Runtime Integration Guide

Status: codec and validator implemented on the feature branch; no agent runtime is wired automatically yet.

## Import

```js
import { createMessage, encode, decode } from '../lib/neurales/index.mjs';
const request = createMessage({
  id: crypto.randomUUID(),
  src: 'nexus',
  dst: 'quant-agent',
  kind: 'REQ',
  op: 'SYS.STATUS',
  body: { scope: 'health' },
  ttl_ms: 3000
});
const wirePayload = encode(request);
```

The receiver must authenticate the transport identity first, then validate it against the envelope:

```js
const message = decode(wirePayload, {
  authenticatedSource: verifiedPeerAgentId,
  expectedDestination: 'quant-agent',
  nowMs: Date.now()
});
```

Never derive `authenticatedSource` from the untrusted message's `src` field. The receiving service must independently authorize the operation, enforce owner scope/RLS, and audit state-changing actions. NEURALESE is a message contract, not an authorization mechanism.

## Current boundaries

- This module performs local encode/decode/validation only; it does not create a network, queue, scheduler, agent registry, or worker.
- The protocol currently rejects unknown major versions, unknown envelope fields and unknown operation codes.
- Default envelope size limit is 64 KiB; callers may lower it per transport.
- Expired TTL is checked when the caller supplies a trusted `nowMs`.
- No secrets, bearer tokens, API keys, or credentials may be placed in `body` or `authz`; `authz` is only a non-secret authorization-context reference.
- Trading operations are intentionally absent from the operation registry. This codec cannot enable orders, paper trading, live trading, withdrawals, or alter autonomy controls.
- Use minified UTF-8 JSON first. Do not claim token or latency savings until measured against the previous message path.


## Runtime pilot wiring (feature branch only)

The current feature branch also wires the N1 envelope into one existing internal handoff path:

- `nexus-agent-runtime` wraps a completed division result as `RES / TASK.COMPLETE`, with `src=division:<code>` and `dst=division:06`, then validates/encodes it before passing the JSON object to the existing service-role `nexus_agent_message_send` RPC.
- The message keeps the existing task ID, correlation ID, execution status, evaluation verdict and proposal-only mode. The existing database RPC remains responsible for approved-agent endpoint checks, task reference checks, payload bounds and audit insertion.
- `nexus-chat` validates N1 payloads returned by the owner-scoped `agent_messages` action against the database-provided source division and the NEXUS destination (`division:06`) before exposing the decoded body. Invalid N1 payloads fail closed; historical non-N1 rows remain tagged `LEGACY_JSON`.
- A TypeScript declaration file accompanies the ESM codec for Deno Edge Function type checking.

This is a narrow division-result handoff pilot, not a claim that every internal request, queue task, worker, or agent has migrated. It requires exact-head CI, disposable integration tests, and independent review before merge. Production Edge Functions are not deployed by this branch.


## Quant task queue pilot (feature branch)

- The NEXUS chat request parser now wraps a valid Quant request as an N1 `REQ / TASK.SUBMIT` envelope with `src=nexus`, `dst=division:04`, `cid=<existing idempotency key>`, a 15-minute TTL matching the queue task deadline, and a body containing only the validated symbol/timeframe.
- The envelope is encoded into the existing `nexus_enqueue_task` `input_ref` field. No new database RPC, migration, permission, table, scheduler or paid dependency is required.
- The Quant worker decodes N1 payloads with the trusted queue source/destination expectations before reading the body. Legacy JSON input remains accepted for already-enqueued tasks and scheduler-created tasks. Invalid N1 envelopes fail closed; the existing Quant task type, approved-agent check, proposal-only stage, lease/fencing and downstream Quant engine path remain unchanged.
- Unit coverage proves NEXUS→Division 04 request encoding, body preservation, sender mismatch rejection and destination mismatch rejection. The protocol codec also tests version, TTL, payload size and strict field validation.
- The feature branch additionally encodes division result handoffs as N1 `RES / TASK.COMPLETE` envelopes for Division 06 and validates them in NEXUS. That return path is dormant in production until Division 06 is separately approved and the matching runtime release is deployed.
- Current production registry evidence: Division 04 is approved (two registry rows at the same division); Divisions 06 and 07 are not approved. NEURALESE adoption does not change agent approval state.
- This is the first live-capable internal queue path, not global protocol adoption. Other task types, legacy messages, and queue producers/consumers remain on their existing contracts until migrated and tested.


Canonical Edge runtime implementation lives at `supabase/functions/_shared/neurales/index.mjs` with adjacent `.d.mts` declarations. `lib/neurales/index.mjs` and `lib/neurales/index.d.mts` are thin re-exports for Node tests and non-Edge consumers; both Edge Functions import the shared runtime path so deployment bundles can include the dependency normally.
