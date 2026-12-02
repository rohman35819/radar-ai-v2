# Agent Platform runtime overview

The Agent Platform is a separate, read-only RADAR AI workspace. The first production-ready iteration intentionally omits animated canvas visualization so the platform is not blocked by decorative rendering.

## Data path
Browser (existing NEXUS anonymous Supabase session) -> `agent-platform-overview` Edge Function (JWT verified) -> `public.nexus_agent_platform_overview` (service_role only) -> private `nexus` tables.

## Owner access
The SQL function fails closed unless all existing NEXUS conversations belong to exactly one owner and that owner matches the verified JWT subject. If a second owner is ever added, access is denied until a deliberate owner allowlist/auth model replaces this bootstrap rule. No client-supplied owner id is trusted.

## Data minimization
Only runtime flags, agent registry metadata, bounded task metadata and bounded audit event action/entity/outcome/time are returned. Task input/output refs, prompts, model responses, private memory, audit metadata, credentials, worker tokens, exchange data and secrets are excluded.

## UI
The page reuses the NEXUS browser session and refresh-token flow. It polls every 10 seconds, displays explicit connection errors and is read-only. No Canvas/demo agents or task controls.