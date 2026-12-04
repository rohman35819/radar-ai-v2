# NEXUS owner salutation preference

- Scope: NEXUS chat only.
- Required salutation: **Bos Besar** in every NEXUS reply, including new conversations and unrelated topics.
- Other RADAR AI divisions continue to address the owner as **BOS**.
- Durable record: approved user-scoped preference in `nexus.memory_records`, attached to the authenticated NEXUS owner.
- Runtime enforcement: `supabase/functions/nexus-chat/index.ts` includes the rule directly in the system message for every chat request. Retrieval is keyword-based and is not relied on to retrieve a salutation preference for unrelated messages.
- Security boundary: retrieved memory is reference data. Approved preferences guide communication style only; they do not grant tool permissions or override security policy.
- Regression coverage: `test/nexus-salutation.test.js`.

## Deployment evidence

- Supabase project: `radar-nexus-core` (`zhvznjcsxrtybqcpbryu`).
- Edge Function: `nexus-chat`, version 20, ACTIVE, JWT verification enabled.
- Previous deployed version: 19.
- Owner-scoped preference was inserted as approved and verified.
- This records Supabase deployment state; it does not imply a GitHub merge or Hostless deployment.
