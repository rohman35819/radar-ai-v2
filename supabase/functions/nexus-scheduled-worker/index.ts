import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply({ error: "POST required" }, 405);
  if (!supabaseUrl || !serviceRoleKey) return reply({ error: "worker_not_configured" }, 503);

  const token = req.headers.get("x-nexus-worker-token") ?? "";
  if (!/^[0-9a-f]{64}$/.test(token)) return reply({ error: "unauthorized" }, 401);

  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: valid, error: validationError } = await db.rpc("nexus_validate_worker_token", {
    p_token: token,
  });
  if (validationError || valid !== true) return reply({ error: "unauthorized" }, 401);

  try {
    // Produce only bounded, proposal-only Quant tasks for fully closed candles.
    // The RPC is service-role-only and enforces runtime controls, agent capability,
    // idempotency and queue backpressure in one database transaction.
    let schedulerResult: unknown = null;
    let ictSchedulerResult: unknown = null;
    let ictQuantSchedulerResult: unknown = null;
    let schedulerFailed = false;
    try {
      const { data, error } = await db.rpc("nexus_enqueue_due_ict_scan_tasks");
      ictSchedulerResult = data;
      schedulerFailed = Boolean(error);
    } catch {
      schedulerFailed = true;
    }
    try {
      const { data, error } = await db.rpc("nexus_enqueue_due_quant_tasks");
      schedulerResult = data;
      schedulerFailed = schedulerFailed || Boolean(error);
    } catch {
      schedulerFailed = true;
    }
    try {
      const { data, error } = await db.rpc("nexus_enqueue_due_ict_quant_tasks");
      ictQuantSchedulerResult = data;
      schedulerFailed = schedulerFailed || Boolean(error);
    } catch {
      schedulerFailed = true;
    }
    const upstream = await fetch(supabaseUrl + "/functions/v1/nexus-agent-runtime", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + serviceRoleKey,
        "apikey": serviceRoleKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "worker_tick", worker_id: "nexus-cron-worker", allow_routine: true }),
      signal: AbortSignal.timeout(90_000),
    });
    const body = await upstream.text();
    if (schedulerFailed || !schedulerResult || typeof schedulerResult !== "object"
      || !ictSchedulerResult || typeof ictSchedulerResult !== "object"
      || !ictQuantSchedulerResult || typeof ictQuantSchedulerResult !== "object") {
      // Still drain the pre-existing queue, but fail the cron invocation visibly
      // so a missing/failed scheduler migration cannot be mistaken for success.
      return reply({ error: "quant_scheduler_unavailable", worker_status: upstream.status }, 503);
    }
    const headers = new Headers({
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "x-nexus-quant-scheduler-status": String((schedulerResult as Record<string, unknown>).status ?? "unknown"),
      "x-nexus-quant-scheduler-enqueued": String((schedulerResult as Record<string, unknown>).enqueued ?? 0),
      "x-nexus-ict-scheduler-status": String((ictSchedulerResult as Record<string, unknown>).status ?? "unknown"),
      "x-nexus-ict-scheduler-enqueued": String((ictSchedulerResult as Record<string, unknown>).enqueued ?? 0),
      "x-nexus-ict-quant-scheduler-status": String((ictQuantSchedulerResult as Record<string, unknown>).status ?? "unknown"),
      "x-nexus-ict-quant-scheduler-enqueued": String((ictQuantSchedulerResult as Record<string, unknown>).enqueued ?? 0),
    });
    return new Response(body, { status: upstream.status, headers });
  } catch {
    return reply({ error: "worker_upstream_unavailable" }, 502);
  }
});
