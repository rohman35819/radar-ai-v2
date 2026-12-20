# NEURALESE Runtime Integration Guide

Status: first production-backed NEXUS → Division 04 Quant queue path deployed; first N1 end-to-end task is not yet observed.

## Shared import

Supabase Edge Functions import the canonical implementation from the shared function directory:

```ts
import { createMessage, decode, encode } from "../_shared/neurales/index.mjs";
```

Node tests and non-Edge consumers can import the re-export at `lib/neurales/index.mjs`.

## Active-path design

The first rollout targets the already-existing NEXUS → Quant Agent queue path:

1. NEXUS validates the requested symbol and timeframe using its existing input contract.
2. NEXUS creates an N1 `REQ / TASK.SUBMIT` envelope with `src=nexus`, `dst=division:04`, the existing idempotency key as `cid`, and a 15-minute TTL matching the queue's task deadline.
3. NEXUS encodes the envelope into the existing `nexus_enqueue_task.input_ref` field. No new RPC, database migration, table, grant, scheduler, or paid dependency is required.
4. The Quant worker decodes the envelope using the trusted queue source/destination expectations before reading the body. It rejects invalid N1 messages. Existing legacy JSON input remains accepted for already-enqueued tasks and scheduler-created task payloads.

The existing queue remains authoritative for task allowlisting, approved-agent assignment, proposal-only autonomy stage, idempotency, lease/fencing, and task audit. The codec does not grant permissions.

## Security requirements

Never derive `authenticatedSource` from the untrusted message's `src` field. The worker uses the trusted queue claim context to set the expected sender and destination. The receiving service must still enforce owner scope/RLS and audit state-changing actions. NEURALESE is a message contract, not an authorization mechanism.

- Reject unknown major versions, unknown envelope fields, unknown operations, expired TTL, malformed bodies and oversized payloads.
- Never put secrets, bearer tokens, API keys or credentials in `body` or `authz`.
- Trading operations are intentionally absent from the operation registry. NEURALESE cannot enable paper trading, live trading, orders, withdrawals, or alter autonomy controls.
- Use minified UTF-8 JSON first. Do not claim token or latency savings until measured against the previous message path.

## Rollout boundaries

- Division 04 is the only production-approved agent at the time of this rollout. Divisions 06 and 07 remain unapproved; NEURALESE does not promote agents or alter capability manifests.
- Only NEXUS `quant.analyze` requests are migrated in this first production pilot. Scheduler-created Quant tasks and all other task/message types retain their existing contracts.
- The NEXUS-to-Division-06 result handoff and broader multi-agent rollout are future phases requiring the corresponding approved agents, runtime wiring, tests and release gates.
- No database migration is required for this first path. Production activation requires deploying both `nexus-chat` and `nexus-agent-runtime` with the shared codec dependency and then verifying one safe read-only Quant request end to end.


## Production deployment record — 21 December 2026 (Jakarta)

- `nexus-agent-runtime` deployed as version 30, `verify_jwt=true`, shared codec included; deployed bundle SHA `bcd2f385757344e22bddafe17dbcb3fb944f0b73a560aec5c7165671a283da6f`.
- `nexus-chat` deployed as version 36, `verify_jwt=true`, shared codec included; deployed bundle SHA `8e02d8acc990a4486a8ffa58de80ab7bd2655a023b84d775ca50cd7347f72a08`.
- Worker deployed first, then NEXUS producer. No database migration, permission grant, secret change, scheduler change, agent promotion, Kill Switch change, autonomy-stage change or trading action was performed.
- Post-deploy logs show a version-30 worker POST returned HTTP 200 and one legacy Quant task was updated. Production query observed zero N1 Quant tasks and one legacy Quant task in the post-deploy window; no post-deploy NEXUS chat invocation was observed. Therefore deployment is verified, legacy worker compatibility is observed, but the N1 request path has not yet been exercised end to end by an authenticated NEXUS request.
