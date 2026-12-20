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


## NEXUS orchestration ingress (feature branch)

- The authenticated NEXUS `orchestrate` and `orchestrate_multi` actions now create an N1 `REQ / TASK.SUBMIT` envelope (`src=nexus`, `dst=nexus-orchestrator`) and send it through the service-role-only `nexus_dispatch_neurales` RPC.
- The additive SQL RPC independently checks envelope version, exact route/operation, required and unknown fields, UTC timestamp, TTL, body shape, size and division-list bounds, then delegates to the existing owner-scoped orchestration functions. Existing routing, owner-approval, approved-agent, queue, audit and `OBSERVE_PROPOSE_ONLY` rules remain the authority; the wrapper grants no new agent permissions.
- The disposable PostgreSQL smoke verifies a valid N1 request reaches the already-approved Division 04 Quant Agent as a queued `quant.analyze` proposal task, and rejects a forged source, expired message and unknown envelope field. CI applies the existing 0026 migration and this additive 0027 migration before running the smoke.
- Current registry boundary from the project master context: Division 04 is the only production-approved agent; Divisions 06 and 07 remain proposed pending BOS agent-approval decisions. This protocol rollout does not promote them.
- Queue task input payloads outside this NEXUS ingress and all other legacy inter-agent message types are not yet migrated. No claim of global adoption is made.
