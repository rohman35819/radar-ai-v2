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
