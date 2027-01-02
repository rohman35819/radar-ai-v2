import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { formatQuantOutput } from "./quant-output.js";
import { decode as decodeNeurales } from "../_shared/neurales/index.mjs";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

const ALLOWED_WORKER_TASKS = new Set(["system.healthcheck", "knowledge.ingest", "quant.analyze"]);
const EXCHANGE_STATUS_URL = "https://radar-ai-v2.hostless.app/api/exchanges/status";
// Must exceed the downstream bounded fetch budget (30s) and stay below the 90s task lease.
const QUANT_AGENT_TIMEOUT_MS = 35000;
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type ClaimedTask = {
  id: string;
  task_type: string;
  input_ref: string | null;
  assigned_agent_id: string | null;
  fencing_token: number;
};

async function recordTick(
  worker: string,
  invocation: string,
  outcome: "idle" | "succeeded" | "failed" | "lease_lost" | "disabled",
  taskId: string | null,
  detail: string,
) {
  const { error } = await db.rpc("nexus_record_worker_tick", {
    p_worker: worker,
    p_invocation_id: invocation,
    p_outcome: outcome,
    p_task_id: taskId,
    p_detail: detail.slice(0, 500),
  });
  if (error) throw new Error("worker_tick_audit_failed");
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return response({ error: "POST required" }, 405);
  if (!url || !service) return response({ error: "worker_not_configured" }, 503);

  const bearer = req.headers.get("authorization") ?? "";
  if (bearer !== "Bearer " + service) return response({ error: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return response({ error: "invalid JSON object" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return response({ error: "invalid JSON" }, 400);
  }

  if (body.action === "ingest") {
    const { data, error } = await db.rpc("nexus_ingest_knowledge", {
      p_namespace: body.namespace,
      p_title: body.title,
      p_body: body.content,
      p_source_uri: body.source_uri,
      p_source_revision: body.source_revision ?? null,
      p_provenance: body.provenance ?? {},
      p_sensitivity: body.sensitivity ?? "internal",
    });
    if (error) return response({ error: "knowledge_ingest_failed" }, 400);
    return response({ accepted: true, document_id: data, approval: "proposed" }, 201);
  }

  if (body.action === "retrieve") {
    const { data, error } = await db.rpc("nexus_retrieve_knowledge", {
      p_namespace: body.namespace,
      p_query: body.query ?? "",
      p_limit: body.limit ?? 5,
    });
    if (error) return response({ error: "knowledge_retrieval_failed" }, 400);
    return response({ results: data ?? [] });
  }

  if (body.action === "enqueue") {
    const taskType = typeof body.task_type === "string" ? body.task_type : "";
    if (!ALLOWED_WORKER_TASKS.has(taskType)) return response({ error: "task_type_not_allowed" }, 400);
    const { data, error } = await db.rpc("nexus_enqueue_task", {
      p_task_type: taskType,
      p_requested_by: body.requested_by ?? "system",
      p_idempotency_key: body.idempotency_key,
      p_input_ref: body.input_ref ?? null,
      p_priority: body.priority ?? 0,
    });
    if (error) return response({ error: "task_enqueue_failed" }, 400);
    return response({ task_id: data, status: "queued" }, 202);
  }

  if (body.action !== "worker_tick") return response({ error: "unsupported_action" }, 400);
  const worker = typeof body.worker_id === "string" && body.worker_id.length > 0 && body.worker_id.length <= 128
    ? body.worker_id : "nexus-edge-worker";
  const invocation = crypto.randomUUID();

  const { data: tasks, error: claimError } = await db.rpc("nexus_claim_task", {
    p_worker: worker,
    p_lease_seconds: 90,
  });
  if (claimError) return response({ error: "task_claim_failed" }, 500);

  const task = Array.isArray(tasks) ? tasks[0] as ClaimedTask | undefined : undefined;
  if (!task) {
    try {
      await recordTick(worker, invocation, "idle", null, "queue_empty_or_runtime_controls_denied");
    } catch {
      return response({ error: "worker_tick_audit_failed" }, 500);
    }
    return response({ worked: false, reason: "queue_empty_or_disabled", invocation_id: invocation });
  }

  const { data: started, error: startError } = await db.rpc("nexus_start_task", {
    p_id: task.id,
    p_worker: worker,
    p_fencing_token: task.fencing_token,
    p_lease_seconds: 90,
  });
  if (startError || started !== true) {
    try {
      await recordTick(worker, invocation, "lease_lost", task.id, "task_start_rejected");
    } catch {
      // Preserve the lease failure as the primary response; database audit may be unavailable.
    }
    return response({ error: "task_lease_lost_before_start", task_id: task.id }, 409);
  }

  let succeeded = false;
  let detail = "";
  try {
    if (!ALLOWED_WORKER_TASKS.has(task.task_type)) throw new Error("task_type_not_allowed");

    if (task.task_type === "system.healthcheck") {
      const parsed = JSON.parse(task.input_ref ?? "{}") as Record<string, unknown>;
      if (parsed.kind === "exchange_preflight") {
        const upstream = await fetch(EXCHANGE_STATUS_URL, {
          method: "GET",
          headers: { "accept": "application/json", "cache-control": "no-cache" },
          signal: AbortSignal.timeout(12000),
        });
        const payload = await upstream.json().catch(() => ({})) as Record<string, unknown>;
        const exchanges = payload.exchanges as Record<string, unknown> | undefined;
        const binance = exchanges?.binance as Record<string, unknown> | undefined;
        const adapter = binance?.order_adapter as Record<string, unknown> | undefined;
        if (!upstream.ok || payload.status !== "success" || !adapter) throw new Error("exchange_adapter_status_unavailable");
        if (adapter.environment !== "testnet" || adapter.live_orders_supported !== false || adapter.live_trading_enabled !== false) {
          throw new Error("exchange_adapter_safety_contract_failed");
        }
        const blockers: string[] = [];
        if (adapter.configured !== true) blockers.push("TESTNET_CREDENTIALS_NOT_CONFIGURED");
        if (adapter.enabled !== true) blockers.push("TESTNET_ORDER_GATE_CLOSED");
        if (adapter.ready !== true) blockers.push("TESTNET_ADAPTER_NOT_READY");
        detail = "exchange.preflight:" + JSON.stringify({
          status: "complete",
          adapter_present: true,
          environment: "testnet",
          configured: adapter.configured === true,
          enabled: adapter.enabled === true,
          ready: adapter.ready === true,
          live_orders_supported: false,
          live_trading_enabled: false,
          orders_ready: adapter.configured === true && adapter.enabled === true && adapter.ready === true,
          blockers,
        });
      } else {
        detail = "NEXUS Edge worker healthcheck OK";
      }
      succeeded = true;
    } else if (task.task_type === "knowledge.ingest") {
      const parsed = JSON.parse(task.input_ref ?? "{}") as Record<string, unknown>;
      const { data, error } = await db.rpc("nexus_ingest_knowledge_task", {
        p_task_id: task.id,
        p_worker: worker,
        p_fencing_token: task.fencing_token,
        p_namespace: parsed.namespace,
        p_title: parsed.title,
        p_body: parsed.content,
        p_source_uri: parsed.source_uri,
        p_source_revision: parsed.source_revision ?? null,
        p_provenance: parsed.provenance ?? {},
        p_sensitivity: parsed.sensitivity ?? "internal",
      });
      if (error || typeof data !== "string") throw new Error("knowledge_ingest_task_failed");
      succeeded = true;
      detail = "proposed:" + data;
    } else if (task.task_type === "quant.analyze") {
      if (!task.assigned_agent_id) throw new Error("quant_agent_not_assigned");
      const rawInput = task.input_ref ?? "{}";
      const rawParsed = JSON.parse(rawInput) as unknown;
      if (!rawParsed || typeof rawParsed !== "object" || Array.isArray(rawParsed)) {
        throw new Error("quant_task_input_invalid");
      }
      const rawRecord = rawParsed as Record<string, unknown>;
      let parsed: Record<string, unknown>;
      if (rawRecord.v === "N1") {
        const envelope = decodeNeurales(rawInput, {
          authenticatedSource: "nexus",
          expectedDestination: "division:04",
        });
        if (envelope.kind !== "REQ" || envelope.op !== "TASK.SUBMIT") {
          throw new Error("quant_task_envelope_operation_invalid");
        }
        parsed = envelope.body;
      } else {
        // Backward compatibility for tasks already queued with legacy JSON.
        parsed = rawRecord;
      }
      const symbol = typeof parsed.symbol === "string" ? parsed.symbol.toUpperCase() : "";
      const timeframe = typeof parsed.timeframe === "string" ? parsed.timeframe.toUpperCase() : "";
      const ictResultId = parsed.ict_result_id === undefined ? null : Number(parsed.ict_result_id);
      if (parsed.ict_result_id !== undefined
        && (!Number.isSafeInteger(ictResultId) || (ictResultId ?? 0) <= 0)) {
        throw new Error("quant_ict_result_id_invalid");
      }
      if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) throw new Error("quant_symbol_missing_or_invalid");
      if (!new Set(["M5", "M15", "M30", "H1", "H4", "D1", "W1"]).has(timeframe)) throw new Error("quant_timeframe_missing_or_invalid");
      let upstream: Response;
      try {
        upstream = await fetch(url + "/functions/v1/nexus-quant-agent", {
          method: "POST",
          headers: { "Authorization": "Bearer " + service, "apikey": service, "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol, timeframe, task_id: task.id, worker, fencing_token: task.fencing_token,
          }),
          signal: AbortSignal.timeout(QUANT_AGENT_TIMEOUT_MS),
        });
      } catch (error) {
        const code = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "QUANT_AGENT_TIMEOUT" : "QUANT_AGENT_UNREACHABLE";
        throw new Error("quant_agent_execution_failed:" + code);
      }
      let result: Record<string, unknown> = {};
      try {
        const parsed = await upstream.json();
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) result = parsed as Record<string, unknown>;
      } catch {
        // Invalid/non-JSON response is a real failure; handled below with HTTP status.
      }
      if (!upstream.ok || result.status !== "analysis_complete") {
        const rawCode = typeof result.error === "string" ? result.error : "";
        const code = /^[A-Z0-9_]{3,64}$/.test(rawCode) ? rawCode : "UPSTREAM_HTTP_" + upstream.status;
        throw new Error("quant_agent_execution_failed:" + code);
      }
      let ictDecision: Record<string, unknown> | null = null;
      if (ictResultId !== null) {
        const { data: decision, error: decisionError } = await db.rpc("nexus_record_ict_quant_decision", {
          p_ict_result_id: ictResultId,
          p_task_id: task.id,
          p_worker: worker,
          p_fencing_token: task.fencing_token,
          p_engine_version: "quant-engine-b45-v1",
          p_quant_result: result,
        });
        if (decisionError || !decision || typeof decision !== "object"
          || !["recorded", "existing"].includes((decision as Record<string, unknown>).status as string)) {
          throw new Error("quant_ict_decision_persist_failed");
        }
        ictDecision = decision as Record<string, unknown>;
      }
      detail = formatQuantOutput(result, { symbol, timeframe });
      if (ictDecision) {
        detail += " ict_decision:" + JSON.stringify({
          decision_id: ictDecision.decision_id,
          decision_status: ictDecision.decision_status,
          reason_codes: ictDecision.reason_codes,
          proposal_only: true,
        });
      }
      if (detail.length > 1900) throw new Error("quant_result_too_large");
      succeeded = true;
    }
  } catch (error) {
    succeeded = false;
    detail = error instanceof Error ? error.message : "worker_error";
  }

  // Renewal immediately before finalization proves the worker still owns a live lease.
  const { data: heartbeat, error: heartbeatError } = await db.rpc("nexus_heartbeat_task", {
    p_id: task.id,
    p_worker: worker,
    p_fencing_token: task.fencing_token,
    p_lease_seconds: 90,
  });
  if (heartbeatError || heartbeat !== true) {
    try {
      await recordTick(worker, invocation, "lease_lost", task.id, "lease_lost_before_finalize");
    } catch {
      // Do not allow audit failure to turn a stale lease into a successful completion.
    }
    return response({ error: "task_lease_lost_before_finalize", task_id: task.id }, 409);
  }

  const { data: finalized, error: finishError } = await db.rpc("nexus_finish_task", {
    p_id: task.id,
    p_worker: worker,
    p_fencing_token: task.fencing_token,
    p_success: succeeded,
    p_output_ref: succeeded ? detail : null,
    p_error: succeeded ? null : detail,
  });
  if (finishError || finalized !== true) {
    try {
      await recordTick(worker, invocation, "lease_lost", task.id, "task_finalize_rejected");
    } catch {
      // A failed audit write must never be treated as a completed task.
    }
    return response({ error: "task_finalize_rejected", task_id: task.id }, 409);
  }

  try {
    await recordTick(worker, invocation, succeeded ? "succeeded" : "failed", task.id, detail);
  } catch {
    return response({ error: "task_completed_but_tick_audit_failed", task_id: task.id }, 500);
  }

  return response({
    worked: true,
    task_id: task.id,
    task_type: task.task_type,
    succeeded,
    finalized: true,
    detail,
    invocation_id: invocation,
  });
});
