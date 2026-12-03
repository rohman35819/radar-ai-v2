# NEXUS owner salutation preference

- Scope: NEXUS chat only.
- Required salutation: **Bos Besar** in every NEXUS reply, including new conversations and messages unrelated to identity or preferences.
- Other RADAR AI divisions continue to address the owner as **BOS**.
- Durable record: approved user-scoped preference in `nexus.memory_records`, scoped to the authenticated NEXUS owner.
- Runtime enforcement: `supabase/functions/nexus-chat/index.ts` includes the salutation rule directly in the system message on every chat request. This is intentional: retrieval is keyword-based and must not be relied on to retrieve a salutation preference for unrelated messages.
- Security boundary: retrieved memory is reference data. Approved preferences may guide communication style only; they never grant tool permissions or override security policy.
- Regression coverage: `test/nexus-salutation.test.js`.

## Deployment evidence

- Supabase project: `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`).
- Edge Function: `nexus-chat`, version 20, ACTIVE, JWT verification enabled.
- Previous deployed version: 19.
- The preference record was inserted as approved and verified in the owner-scoped memory table.
- This documents Supabase deployment state; it does not imply a GitHub merge or Hostless deployment.
