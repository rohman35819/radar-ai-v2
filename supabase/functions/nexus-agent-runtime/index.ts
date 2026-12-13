import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { executePaperWorkerCycle, type PaperWorkerSignal } from "../../../src/paper/paper-worker-executor.mts";
import type { PaperState, SymbolMarketData } from "../../../src/quant/quantFeeder.ts";
import { executeDivisionTask } from "./division-executors.mjs";
import { buildTaskEvaluation } from "./task-evaluation.mjs";
import { selectUsdmPerpetualUniverse } from "../nexus-quant-agent/universe.js";
import { detectIctSetup, ICT_TIMEFRAMES, parseBinanceKlines } from "../nexus-quant-agent/ict.js";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const PUBLIC_SITE_URL = "https://radar-ai-v2.hostless.app";
const EXCHANGE_STATUS_URL = PUBLIC_SITE_URL + "/api/exchanges/status";

// Opt-in only. The environment flag is deliberately absent from production until
// Divisi 01/05 approval, Quant directional signal readiness and Testnet-free paper drills.
const PAPER_WORKER_ENABLED = Deno.env.get("NEXUS_PAPER_WORKER_ENABLED") === "true";
const ALLOWED_WORKER_TASKS = new Set([
  "system.healthcheck",
  "knowledge.ingest",
  "quant.analyze",
  "quant.universe_scan",
  "division.audit",
  "division.research",
  "orchestration.handoff",
]);
const isAllowedWorkerTask = (taskType: string) =>
  ALLOWED_WORKER_TASKS.has(taskType) || (taskType === "paper.cycle" && PAPER_WORKER_ENABLED);
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type ClaimedTask = {
  id: string;
  task_type: string;
  input_ref: string | null;
  assigned_agent_id: string | null;
  fencing_token: number;
  requested_by: string;
};

async function fetchBounded(url: string, timeoutMs: number, asJson: boolean): Promise<unknown> {
  try {
    const upstream = await fetch(url, {
      headers: { accept: asJson ? "application/json" : "text/html", "cache-control": "no-cache" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!upstream.ok) return null;
    return asJson ? await upstream.json() : (await upstream.text()).slice(0, 200000);
  } catch {
    return null;
  }
}

async function mapBounded<T, R>(items: readonly T[], concurrency: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await mapper(item);
    }
  });
  await Promise.all(workers);
  return results;
}

async function collectDivisionContext(
  divisionCode: string,
  goal: string,
  quantResult: unknown,
  ownerSubject: string,
): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = {};
  if (divisionCode === "01" || divisionCode === "02") {
    try {
      const page = await fetch(PUBLIC_SITE_URL, {
        headers: { accept: "text/html", "cache-control": "no-cache" },
        signal: AbortSignal.timeout(8000),
      });
      if (page.ok) {
        context.publicHeaders = Object.fromEntries(page.headers.entries());
        context.publicHtml = (await page.text()).slice(0, 200000);
      }
    } catch {
      // Missing context is reported by the executor as INSUFFICIENT_DATA.
    }
  }
  if (divisionCode === "03") context.exchangeStatus = await fetchBounded(EXCHANGE_STATUS_URL, 8000, true);
  if (divisionCode === "05" || divisionCode === "06") {
    const { data } = await db.rpc("nexus_division_health_internal");
    context.health = data ?? null;
  }
  if (divisionCode === "07") {
    const { data: stats, error: statsError } = await db.rpc("nexus_memory_stats");
    context.memoryStats = statsError ? null : stats ?? null;
    const { data: records, error: recordsError } = await db.rpc("nexus_retrieve_division_memory", {
      p_owner_subject: ownerSubject, p_division_code: divisionCode,
      p_query: goal.slice(0, 120), p_limit: 10,
    });
    context.memoryRecords = recordsError ? null : Array.isArray(records) ? records : [];
  }
  if (divisionCode === "08") {
    const { data } = await db.rpc("nexus_retrieve_knowledge", {
      p_namespace: "procurement",
      p_query: goal.slice(0, 120),
      p_limit: 5,
    });
    context.knowledgeDocs = Array.isArray(data)
      ? data.map((doc: { title?: string; source_uri?: string }) => ({ title: doc.title, source_uri: doc.source_uri }))
      : [];
  }
  if (divisionCode === "04") context.quantResult = quantResult ?? null;
  return context;
}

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
    let routineTaskId: string | null = null;
    if (body.allow_routine === true) {
      const { data: routine, error: routineError } = await db.rpc("nexus_enqueue_routine_health", { p_worker: worker });
      if (!routineError && typeof routine === "string") routineTaskId = routine;
    }
    try {
      await recordTick(worker, invocation, "idle", null, "queue_empty_or_runtime_controls_denied");
    } catch {
      return response({ error: "worker_tick_audit_failed" }, 500);
    }
    return response({ worked: false, reason: "queue_empty_or_disabled", routine_task_id: routineTaskId, invocation_id: invocation });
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

  // Keep long-running tasks alive only while this worker still owns the current
  // lease. Every effect RPC independently validates the same fencing token.
  let leaseHeartbeatLost = false;
  let leaseHeartbeatInFlight = false;
  let leaseHeartbeatPromise: Promise<void> = Promise.resolve();
  const leaseHeartbeatTimer = setInterval(() => {
    if (leaseHeartbeatInFlight || leaseHeartbeatLost) return;
    leaseHeartbeatInFlight = true;
    leaseHeartbeatPromise = (async () => {
      const { data, error } = await db.rpc("nexus_heartbeat_task", {
        p_id: task.id,
        p_worker: worker,
        p_fencing_token: task.fencing_token,
        p_lease_seconds: 90,
      });
      if (error || data !== true) leaseHeartbeatLost = true;
    })().catch(() => {
      leaseHeartbeatLost = true;
    }).finally(() => {
      leaseHeartbeatInFlight = false;
    });
  }, 30_000);

  const stopLeaseHeartbeat = async (): Promise<boolean> => {
    clearInterval(leaseHeartbeatTimer);
    await leaseHeartbeatPromise;
    return !leaseHeartbeatLost;
  };

  let succeeded = false;
  let detail = "";
  let paperEnqueueReady = false;
  try {
    if (!isAllowedWorkerTask(task.task_type)) throw new Error("task_type_not_allowed");

    if (task.task_type === "system.healthcheck") {
      succeeded = true;
      detail = "NEXUS Edge worker healthcheck OK";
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
    } else if (task.task_type === "paper.cycle") {
      if (!PAPER_WORKER_ENABLED) throw new Error("paper_worker_disabled");
      const parsed = JSON.parse(task.input_ref ?? "{}") as Record<string, unknown>;
      if (parsed.schema_version !== "paper-cycle.v1" || !task.assigned_agent_id) {
        throw new Error("paper_cycle_contract_invalid");
      }
      const signal = parsed.signal as PaperWorkerSignal;
      if (!signal || signal.task_id !== task.id || signal.source_task_id !== signal.provenance_ref) {
        throw new Error("paper_cycle_signal_provenance_invalid");
      }
      const rawMarket = parsed.market && typeof parsed.market === "object"
        ? parsed.market as Record<string, unknown> : {};
      const market = {
        symbol: rawMarket.symbol,
        ticker: rawMarket.ticker,
        orderBook: rawMarket.orderBook,
        orderBookHistory: [],
        trades: [],
        derivatives: {},
        candlesByTimeframe: { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] },
        lastPrice: rawMarket.lastPrice,
        updatedAt: rawMarket.updatedAt,
      } as unknown as SymbolMarketData;
      const execution = parsed.execution && typeof parsed.execution === "object"
        ? parsed.execution as Record<string, unknown> : {};
      const feeBps = typeof execution.fee_bps === "number" ? execution.fee_bps : 4;
      const slippageBps = typeof execution.slippage_bps === "number" ? execution.slippage_bps : 1;
      const { data: prior, error: readError } = await db.rpc("nexus_read_paper_state");
      if (readError) throw new Error("paper_state_read_failed");
      const priorState = prior && typeof prior === "object" && "state" in prior
        ? (prior as Record<string, unknown>).state as PaperState : null;
      const result = executePaperWorkerCycle({
        signal, market, previous_state: priorState, now_ms: Date.now(),
        fee_bps: feeBps, slippage_bps: slippageBps, max_notional_fraction: 0.1,
      });
      if (result.status === "no_action" || !result.fill) {
        succeeded = true;
        detail = "paper.no_action";
      } else {
        const fill = result.fill;
        const intent = {
          idempotency_key: task.id + ":paper-cycle",
          intent_id: task.id,
          symbol: fill.symbol,
          side: fill.side,
          quantity: fill.quantity,
          reference_price: fill.reference_price,
          provenance_ref: signal.source_task_id,
          status: "recorded",
        };
        // Stop the periodic renewal before the fenced commit finalizes the
        // task. nexus_commit_paper_cycle sets status='succeeded', so a heartbeat
        // that is still in flight when the commit lands is guaranteed to be
        // rejected; checking afterwards would report a successful commit as a
        // lost lease. The last successful heartbeat still leaves a full lease
        // window for the commit itself.
        if (!await stopLeaseHeartbeat()) {
          try {
            await recordTick(worker, invocation, "lease_lost", task.id, "lease_lost_before_paper_commit");
          } catch {
            // A missing audit write must never allow a stale worker to commit.
          }
          return response({ error: "task_lease_lost_before_effect", task_id: task.id }, 409);
        }
        const { data: committed, error: commitError } = await db.rpc("nexus_commit_paper_cycle", {
          p_task_id: task.id,
          p_worker: worker,
          p_fencing_token: task.fencing_token,
          p_intent: intent,
          p_fill: fill,
          p_state: result.state,
        });
        if (commitError || !committed || typeof committed !== "object"
          || !["completed", "replayed"].includes((committed as Record<string, unknown>).status as string)
          || (committed as Record<string, unknown>).task_id !== task.id) {
          throw new Error("paper_atomic_commit_failed");
        }
        const revision = (committed as Record<string, unknown>).revision;
        const committedDetail = "paper.cycle:" + String(revision ?? "replayed");
        try {
          await recordTick(worker, invocation, "succeeded", task.id, committedDetail);
        } catch {
          return response({ error: "paper_cycle_committed_tick_audit_failed", task_id: task.id }, 500);
        }
        return response({
          worked: true, task_id: task.id, task_type: task.task_type,
          succeeded: true, finalized: true, detail: committedDetail, invocation_id: invocation,
        });
      }
    } else if (task.task_type === "quant.analyze" || task.task_type === "quant.universe_scan") {
      if (!task.assigned_agent_id) throw new Error("quant_agent_not_assigned");
      const parsed = JSON.parse(task.input_ref ?? "{}") as Record<string, unknown>;
      const isUniverseScanTask = task.task_type === "quant.universe_scan";
      if (isUniverseScanTask !== (parsed.schema_version === "ict-universe-scan.v1")) {
        throw new Error("universe_scan_task_contract_mismatch");
      }
      if (parsed.schema_version === "ict-universe-scan.v1") {
        const timeframe = typeof parsed.timeframe === "string" ? parsed.timeframe : "";
        const timeframeMeta = ICT_TIMEFRAMES[timeframe as keyof typeof ICT_TIMEFRAMES];
        const closedBarOpenMs = typeof parsed.closed_bar_open === "string" ? Date.parse(parsed.closed_bar_open) : Number.NaN;
        if (!timeframeMeta || parsed.max_symbols !== 5 || !Number.isFinite(closedBarOpenMs)) {
          throw new Error("ict_scan_contract_invalid");
        }
        const [exchangeResponse, tickerResponse] = await Promise.all([
          fetch("https://fapi.binance.com/fapi/v1/exchangeInfo", {
            headers: { accept: "application/json", "cache-control": "no-cache" },
            signal: AbortSignal.timeout(12000),
          }),
          fetch("https://fapi.binance.com/fapi/v1/ticker/24hr", {
            headers: { accept: "application/json", "cache-control": "no-cache" },
            signal: AbortSignal.timeout(12000),
          }),
        ]);
        if (!exchangeResponse.ok || !tickerResponse.ok) throw new Error("binance_public_market_unavailable");
        const [exchangeInfo, tickers] = await Promise.all([exchangeResponse.json(), tickerResponse.json()]);
        const candidates = selectUsdmPerpetualUniverse({
          exchangeInfo, tickers, maxSymbols: 5,
          offset: Number.isInteger(parsed.universe_offset) ? Number(parsed.universe_offset) : 0,
          minQuoteVolumeUsd: 5000000,
        }).map((candidate, index) => ({ ...candidate, rank: index + 1 }));
        const scannedAtMs = Date.now();
        const scannedAt = new Date(scannedAtMs).toISOString();
        let binanceRateLimited = false;
        const ictResults = await mapBounded(candidates, 10, async (candidate) => {
          if (binanceRateLimited) {
            return {
              symbol: candidate.symbol, status: "FAILED", bias: "NEUTRAL",
              confluenceScore: 0, setupTypes: [], lastPrice: null, closedCandleAt: null,
              details: { reason: "BINANCE_RATE_LIMITED_COOLDOWN" },
            };
          }
          try {
            const endpoint = new URL("https://fapi.binance.com/fapi/v1/klines");
            endpoint.searchParams.set("symbol", candidate.symbol);
            endpoint.searchParams.set("interval", timeframeMeta.interval);
            endpoint.searchParams.set("limit", "120");
            const marketResponse = await fetch(endpoint, {
              headers: { accept: "application/json", "cache-control": "no-cache" },
              signal: AbortSignal.timeout(8000),
            });
            if (!marketResponse.ok) {
              if (marketResponse.status === 418 || marketResponse.status === 429) binanceRateLimited = true;
              return {
                symbol: candidate.symbol, status: "FAILED", bias: "NEUTRAL",
                confluenceScore: 0, setupTypes: [], lastPrice: null, closedCandleAt: null,
                details: { reason: marketResponse.status === 429 || marketResponse.status === 418
                  ? "BINANCE_RATE_LIMITED" : "BINANCE_KLINES_HTTP_ERROR" },
              };
            }
            const candles = parseBinanceKlines(await marketResponse.json());
            const targetCandle = candles.find((candle) => candle.openTime === closedBarOpenMs);
            if (!targetCandle || targetCandle.closeTime >= scannedAtMs) {
              return {
                symbol: candidate.symbol, status: "STALE", bias: "NEUTRAL",
                confluenceScore: 0, setupTypes: [], lastPrice: null, closedCandleAt: null,
                details: { reason: targetCandle ? "SCHEDULED_CANDLE_NOT_CLOSED" : "SCHEDULED_CANDLE_NOT_FOUND" },
              };
            }
            const targetCandles = candles.filter((candle) => candle.openTime <= closedBarOpenMs);
            const result = detectIctSetup({ candles: targetCandles, timeframe, now: scannedAtMs });
            return {
              symbol: candidate.symbol, status: result.status, bias: result.bias,
              confluenceScore: result.confluenceScore, setupTypes: result.setupTypes,
              lastPrice: result.lastPrice ?? null, closedCandleAt: result.closedCandleAt ?? null,
              details: result,
            };
          } catch {
            return {
              symbol: candidate.symbol, status: "FAILED", bias: "NEUTRAL",
              confluenceScore: 0, setupTypes: [], lastPrice: null, closedCandleAt: null,
              details: { reason: "BINANCE_KLINES_FETCH_FAILED" },
            };
          }
        });
        const { data: scanId, error: persistError } = await db.rpc("nexus_store_ict_universe_scan", {
          p_task_id: task.id, p_worker: worker, p_fencing_token: task.fencing_token,
          p_timeframe: timeframe, p_candidates: candidates, p_results: ictResults,
          p_scanned_at: scannedAt,
          p_exchange_metadata: {
            exchange: "binance_usdm", source: "public_rest", volume_window: "24h",
            min_quote_volume_usd: 5000000, universe_limit: 5,
            timeframe, interval: timeframeMeta.interval, kline_limit: 120,
            universe_offset: Number.isInteger(parsed.universe_offset) ? Number(parsed.universe_offset) : 0,
          },
        });
        if (persistError || typeof scanId !== "string") throw new Error("ict_universe_scan_persist_failed");
        const signalCount = ictResults.filter((item) => item.status === "SIGNAL_READY").length;
        const failedCount = ictResults.filter((item) => item.status === "FAILED" || item.status === "STALE").length;
        detail = "quant.universe_scan:" + JSON.stringify({
          scan_id: scanId, scanned_at: scannedAt, timeframe,
          candidate_count: candidates.length, signal_count: signalCount, failed_count: failedCount,
        });
        succeeded = true;
      } else {
        if (!task.assigned_agent_id) throw new Error("quant_agent_not_assigned");
        const symbol = typeof parsed.symbol === "string" ? parsed.symbol.toUpperCase() : "";
        const timeframe = typeof parsed.timeframe === "string" ? parsed.timeframe.toUpperCase() : "";
        const ictResultId = parsed.ict_result_id === undefined ? null : Number(parsed.ict_result_id);
        if (parsed.ict_result_id !== undefined
          && (!Number.isSafeInteger(ictResultId) || (ictResultId ?? 0) <= 0)) {
          throw new Error("quant_ict_result_id_invalid");
        }
        if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) throw new Error("quant_symbol_missing_or_invalid");
        if (!new Set(["M5", "M15", "M30", "H1", "H4", "D1"]).has(timeframe)) {
          throw new Error("quant_timeframe_missing_or_invalid");
        }
        const upstream = await fetch(url + "/functions/v1/nexus-quant-agent", {
          method: "POST",
          headers: { "Authorization": "Bearer " + service, "apikey": service, "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol, timeframe, task_id: task.id, worker, fencing_token: task.fencing_token,
          }),
          signal: AbortSignal.timeout(25000),
        });
        const result = await upstream.json().catch(() => ({})) as Record<string, unknown>;
        if (!upstream.ok || result.status !== "analysis_complete") throw new Error("quant_agent_execution_failed");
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
        const engine = result.engine && typeof result.engine === "object" ? result.engine as Record<string, unknown> : {};
        const snapshot = result.snapshot && typeof result.snapshot === "object" ? result.snapshot as Record<string, unknown> : {};
        const diagnostics = snapshot.diagnostics && typeof snapshot.diagnostics === "object"
          ? snapshot.diagnostics as Record<string, unknown> : {};
        const marketResult = result.market && typeof result.market === "object"
          ? result.market as Record<string, unknown> : null;
        detail = "quant.analyze:" + JSON.stringify({
          symbol: result.symbol, timeframe: result.timeframe, as_of: result.as_of,
          generated_at: result.generated_at, source_bar_as_of: result.source_bar_as_of,
          direction: snapshot.direction, composite_alpha_score: snapshot.composite_alpha_score,
          reference_price: result.reference_price,
          formula_count: engine.formula_count, evaluated_count: engine.evaluated_count,
          risk_filter_strength: snapshot.risk_filter_strength, signal_state: snapshot.signal_state,
          diagnostics, market: marketResult,
          ict_decision: ictDecision ? {
            decision_id: ictDecision.decision_id,
            decision_status: ictDecision.decision_status,
            reason_codes: ictDecision.reason_codes,
            proposal_only: true,
          } : null,
        });
        if (detail.length > 1900) throw new Error("quant_result_too_large");
        paperEnqueueReady = ictResultId === null && PAPER_WORKER_ENABLED && snapshot.signal_state === "SIGNAL_CONFIRMED"
          && (snapshot.direction === "LONG" || snapshot.direction === "SHORT" || snapshot.direction === "NEUTRAL");
        succeeded = true;
      }
    } else if (
      task.task_type === "division.audit" ||
      task.task_type === "division.research" ||
      task.task_type === "orchestration.handoff"
    ) {
      if (!task.assigned_agent_id) throw new Error("division_agent_not_assigned");
      const parsed = JSON.parse(task.input_ref ?? "{}") as Record<string, unknown>;
      const divisionCode = typeof parsed.division_code === "string" ? parsed.division_code : "";
      if (!/^0[1-8]$/.test(divisionCode)) throw new Error("invalid_division_code");
      const goal = typeof parsed.goal === "string" ? parsed.goal.slice(0, 2000) : "";
      if (!goal) throw new Error("orchestration_goal_missing");
      const correlationId = typeof parsed.correlation_id === "string" ? parsed.correlation_id.slice(0, 128) : "";

      // Division 04 executes the real quant engine; other divisions execute bounded,
      // read-only specialist routines over verified context collected below.
      let quantResult: unknown = null;
      if (divisionCode === "04") {
        const symbol = typeof parsed.symbol === "string" ? parsed.symbol.toUpperCase() : "";
        const timeframe = typeof parsed.timeframe === "string" ? parsed.timeframe.toUpperCase() : "";
        if (symbol && timeframe && /^[A-Z0-9]{2,15}USDT$/.test(symbol)
          && new Set(["M5", "M15", "M30", "H1", "H4", "D1"]).has(timeframe)) {
          const upstream = await fetch(url + "/functions/v1/nexus-quant-agent", {
            method: "POST",
            headers: { "Authorization": "Bearer " + service, "apikey": service, "Content-Type": "application/json" },
            body: JSON.stringify({ symbol, timeframe }),
            signal: AbortSignal.timeout(25000),
          });
          quantResult = await upstream.json().catch(() => ({}));
          if (!upstream.ok || (quantResult as Record<string, unknown>).status !== "analysis_complete") {
            throw new Error("quant_agent_execution_failed");
          }
        }
      }

      const context = await collectDivisionContext(divisionCode, goal, quantResult, task.requested_by);
      const execution = executeDivisionTask(
        { division_code: divisionCode, task_type: task.task_type, goal, correlation_id: correlationId },
        context,
      );
      const executionStatus = typeof execution.status === "string" ? execution.status : "EXECUTION_FAILED";
      const { data: saved, error: saveError } = await db.rpc("nexus_save_task_result", {
        p_task_id: task.id,
        p_worker: worker,
        p_fencing_token: task.fencing_token,
        p_division_code: divisionCode,
        p_status: executionStatus,
        p_summary: execution.summary,
        p_result: execution,
      });
      if (saveError || saved !== true) throw new Error("division_result_persist_failed");

      // Evaluation is additive and permission-neutral. A missing RPC during a
      // staged deployment is tolerated; any other failure fails closed.
      const evaluation = buildTaskEvaluation(execution);
      const { data: evaluated, error: evaluationError } = await db.rpc("nexus_record_task_evaluation", {
        p_task_id: task.id,
        p_worker: worker,
        p_fencing_token: task.fencing_token,
        p_evaluator: evaluation.evaluator,
        p_rubric_version: evaluation.rubric_version,
        p_score: evaluation.score,
        p_verdict: evaluation.verdict,
        p_evidence_ref: (task.id + "|" + correlationId).slice(0, 240),
      });
      const evaluationCode = typeof evaluationError?.code === "string" ? evaluationError.code : "";
      if (evaluationError && evaluationCode !== "PGRST202" && evaluationCode !== "42883") {
        throw new Error("task_evaluation_persist_failed");
      }
      if (!evaluationError && evaluated !== true) throw new Error("task_evaluation_not_recorded");
      const evaluationRecorded = !evaluationError && evaluated === true;

      const { data: orchestratorId, error: orchestratorError } = await db.rpc("nexus_orchestrator_agent_id");
      if (orchestratorError || typeof orchestratorId !== "string") throw new Error("orchestrator_not_available");
      if (orchestratorId === task.assigned_agent_id) throw new Error("orchestrator_self_message");
      const { error: messageError } = await db.rpc("nexus_agent_message_send", {
        p_from_agent_id: task.assigned_agent_id,
        p_to_agent_id: orchestratorId,
        p_task_id: task.id,
        p_message_type: "result",
        p_payload: {
          task_id: task.id,
          division_code: divisionCode,
          correlation_id: correlationId,
          status: executionStatus,
          summary: execution.summary,
          findings_count: execution.findings.length,
          blockers: execution.blockers,
          evaluation_verdict: evaluation.verdict,
          evaluation_recorded: evaluationRecorded,
          mode: "OBSERVE_PROPOSE_ONLY",
        },
      });
      if (messageError) throw new Error("division_result_message_failed");
      if (executionStatus === "INSUFFICIENT_DATA") {
        await db.rpc("nexus_escalate", {
          p_task_id: task.id,
          p_worker: worker,
          p_fencing_token: task.fencing_token,
          p_reason: execution.blockers.join("; ").slice(0, 1200),
          p_severity: "warning",
        });
      }
      detail = "division.executed:" + divisionCode + "|" + executionStatus
        + "|evaluation=" + evaluation.verdict + ":" + String(evaluationRecorded)
        + "|" + execution.summary.slice(0, 600);
      succeeded = true;
    }
  } catch (error) {
    succeeded = false;
    detail = error instanceof Error ? error.message : "worker_error";
  }

  // Stop periodic renewal and await any in-flight heartbeat before the final fenced renewal.
  if (!await stopLeaseHeartbeat()) {
    try {
      await recordTick(worker, invocation, "lease_lost", task.id, "lease_lost_during_execution");
    } catch {
      // A missing audit write must never convert lease loss into success.
    }
    return response({ error: "task_lease_lost_during_execution", task_id: task.id }, 409);
  }

  // Final renewal closes the gap between the last periodic heartbeat and commit.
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

  if (succeeded && task.task_type === "quant.analyze" && paperEnqueueReady) {
    const { data: enqueueResult, error: enqueueError } = await db.rpc("nexus_enqueue_paper_cycle_from_quant", {
      p_source_task_id: task.id,
      p_fee_bps: 4,
      p_slippage_bps: 1,
    });
    if (enqueueError || !enqueueResult || typeof enqueueResult !== "object") {
      detail += ";paper_enqueue=denied";
    } else {
      const enqueueStatus = (enqueueResult as Record<string, unknown>).status;
      detail += ";paper_enqueue=" + (enqueueStatus === "enqueued" || enqueueStatus === "existing" ? String(enqueueStatus) : "denied");
    }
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
