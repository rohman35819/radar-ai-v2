# Agent Platform — Live Activity UI Contract

**Status (3 December 2026):** UI proposal in an isolated branch. The page and Canvas renderer are not connected to the live NEXUS database yet. Do not describe the page as live or the agents as active.

## Product boundary

- Agent Platform is a separate RADAR AI navigation destination; Quant Trading remains a separate workspace.
- The page is read-only observability. It does not enqueue tasks, change runtime controls, approve work, deploy code, or submit exchange orders.
- The Canvas is data-driven: only registered agents and recent runtime events supplied by the server may create agent nodes or animated event particles.
- No sample/demo agents or synthetic activity may appear in production. Missing API data must produce an explicit disconnected state, not an animated imitation of activity.
- The central NEXUS node is a control-plane label, not proof that an autonomous supervisor process is currently running.

## Read API contract

The frontend expects:

`GET /api/agent-platform/snapshot`

Successful response:

```json
{
  "status": "success",
  "snapshot": {
    "source": "nexus",
    "checked_at": "ISO-8601 timestamp",
    "controls": {
      "paused": true,
      "kill_switch": true,
      "autonomy_stage": 0,
      "max_concurrency": 1,
      "daily_budget_usd": 0
    },
    "agents": [
      {
        "agent_id": "uuid",
        "agent_key": "market-observer",
        "display_name": "Market Observer",
        "division_code": "03",
        "role_title": "Market Data Observer",
        "status": "paused"
      }
    ],
    "tasks": [
      {
        "task_id": "uuid",
        "agent_id": "uuid",
        "status": "queued"
      }
    ],
    "events": [
      {
        "event_id": "uuid",
        "occurred_at": "ISO-8601 timestamp",
        "actor_type": "agent",
        "actor_id": "market-observer",
        "event_type": "task.claimed",
        "entity_type": "task",
        "entity_id": "uuid",
        "agent_id": "uuid",
        "outcome": "success"
      }
    ]
  }
}
```

Unavailable response must use non-success status and a stable error code/message. The frontend must not infer that an empty list means zero agents unless the server explicitly returns a successful snapshot.

## Security requirements for the backend adapter

1. Read only from the reconciled live `nexus` schema; do not create a parallel `radar_agent` registry.
2. Use a server-side credential only. Never send Supabase secret/service-role keys to the browser.
3. Require BOS-authenticated session or an equivalent server-verified owner/admin identity before returning registry, task or audit details. The current public dashboard shell is not sufficient authentication for private task data.
4. Return allowlisted metadata only. Do not expose task input/result payloads, prompts, memory bodies, secrets, exchange data, stack traces, or raw event metadata.
5. Enforce a bounded time window and result limit (e.g. latest 50 events); order by server timestamp.
6. Read controls, agents, tasks and audit events from a consistent source; mark partial failures rather than filling missing fields with fabricated defaults.
7. The frontend polls every 15 seconds and uses the latest event timestamp for Canvas motion. The renderer only animates events within the last 60 seconds and only when an event resolves to a registered agent.
8. Keep the Stage 0 pause/kill switch and USD 0 budget intact. The page is not a control surface for changing them.

## Acceptance criteria

- Empty/disconnected API state is visually explicit and shows no fake agent/task counts.
- Agent nodes are generated only from `snapshot.agents`.
- Event particles are generated only from recent `snapshot.events` with a registered target agent.
- Stale, malformed, or unavailable data never appears as live.
- The activity feed renders safe metadata via text nodes (no untrusted HTML injection).
- Desktop/mobile layout remains usable.
- Backend integration is a separate Divisi 06 + Divisi 01 + Divisi 05 task; no production DB or Edge Function changes are included in this UI PR.
