# Agent Platform UI — Live Activity contract

## Purpose
The standalone Agent Platform console is read-only. It must never trigger tasks, change runtime controls, request credentials, or execute trades.

## Expected endpoint
`GET /api/agent-platform/overview`

The endpoint is intentionally not implemented by this UI-only change. Divisi 06 must provide it after reconciling the live private `nexus` schema and completing security review under issue #243. The endpoint must authenticate the BOS session or another explicitly approved owner identity and return a minimized, sanitized snapshot.

## Response contract
```json
{
  "ok": true,
  "source": "nexus",
  "generated_at": "2026-12-03T00:00:00.000Z",
  "runtime": {
    "worker_enabled": true,
    "paused": false,
    "kill_switch": false,
    "autonomy_stage": 0,
    "max_concurrency": 1,
    "daily_budget_usd": 0
  },
  "agents": [
    { "id": "agent-id", "name": "Agent Market", "role": "Market intelligence", "status": "idle", "model": "provider/model" }
  ],
  "tasks": [
    { "id": "task-id", "agent_id": "agent-id", "type": "system.healthcheck", "status": "queued", "created_at": "2026-12-03T00:00:00.000Z", "updated_at": "2026-12-03T00:00:00.000Z" }
  ],
  "events": [
    { "id": "event-id", "agent_id": "agent-id", "task_id": "task-id", "event_type": "task.claimed", "summary": "Sanitized short description", "created_at": "2026-12-03T00:00:00.000Z" }
  ]
}
```

## Security and privacy requirements
- Validate caller identity server-side; never trust an owner ID supplied in query/body.
- Query only the private `nexus` schema through a reviewed server-side function/RPC; never expose service-role credentials or worker tokens to the browser.
- Do not return prompts, model responses, task payloads, secrets, worker tokens, exchange account data, private memory bodies, or unredacted error stacks.
- Enforce bounded arrays (agents <= 100, tasks <= 500, events <= 500), pagination/windowing, and rate limits.
- Use a stable allowlist of fields and safe summaries. No direct table exposure or new public RLS policies.
- Empty registry means zero agents and idle topology; never seed live data with fictional agents.
- Return 503 or an explicit unavailable response when the source is not ready; do not silently substitute demo values.

## Visualization semantics
- Nodes are registered agents returned by the endpoint.
- Lines represent the NEXUS-to-agent task relationship.
- Animated particles are permitted only for agents with actual events in the snapshot.
- Demo preview is explicitly marked DEMO and must never be described as live.
- Respect `prefers-reduced-motion` and show textual status independent of the canvas.
