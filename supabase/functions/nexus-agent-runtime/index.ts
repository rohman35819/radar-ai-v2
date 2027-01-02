import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { normaliseProposalFile } from "../../../src/paper/proposal-source.mts";
import { sizeAcceptedDecision } from "../../../src/paper/decision-sizing.mts";
import { PAPER_MVP_CONFIG } from "../../../src/paper/mvp-config.mts";
import { executeDivisionTask } from "./division-executors.mjs";
import { buildTaskEvaluation } from "./task-evaluation.mjs";
import { selectUsdmPerpetualUniverse } from "../nexus-quant-agent/universe.js";
import { detectIctSetup, ICT_TIMEFRAMES, parseBinanceKlines } from "../nexus-quant-agent/ict.js";
import { resolveFuturesSource, futuresUrl } from "../nexus-quant-agent/quant/futures-source.mts";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const PUBLIC_SITE_URL = "https://radar-ai-v2.hostless.app";
const EXCHANGE_STATUS_URL = PUBLIC_SITE_URL + "/api/exchanges/status";

// Opt-in only. The environment flag is deliberately absent from production until
// Divisi 01/05 approval, Quant directional signal readiness and Testnet-free paper drills.
const PAPER_WORKER_ENABLED = Deno.env.get("NEXUS_PAPER_WORKER_ENABLED") === "true";
// Must exceed nexus-quant-agent's bounded public-fetch budget (30s) and stay below the 90s lease.
const QUANT_AGENT_TIMEOUT_MS = 35000;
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
  ALLOWED_WORKER_TASKS.has(taskType)
  || (PAPER_WORKER_ENABLED && (taskType === "paper.cycle" || taskType === "paper.monitor"));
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

/** Calls nexus-quant-agent with bounded timeout and preserves sanitized failure reason codes. */
async function callQuantAgent(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  let upstream: Response;
  try {
    upstream = await fetch(url + "/functions/v1/nexus-quant-agent", {
      method: "POST",
      headers: { "Authorization": "Bearer " + service, "apikey": service, "Content-Type": "application/json" },
      body: JSON.stringify(body),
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
    // Non-JSON body is a real failure; handled with the HTTP status below.
  }
  if (!upstream.ok || result.status !== "analysis_complete") {
    const rawCode = typeof result.error === "string" ? result.error : "";
    const code = /^[A-Z0-9_]{3,64}$/.test(rawCode) ? rawCode : "UPSTREAM_HTTP_" + upstream.status;
    throw new Error("quant_agent_execution_failed:" + code);
  }
  return result;
}



async function fetchPaperJson(url: string, endpoint: string): Promise<unknown> {
  for (let attempt=0; attempt<=2; attempt+=1) {
    try {
      const upstream=await fetch(url,{headers:{accept:"application/json","cache-control":"no-cache"},signal:AbortSignal.timeout(8000)});
      if (upstream.status===429 || upstream.status>=500) {
        if (attempt<2) { await new Promise((resolve)=>setTimeout(resolve,250*(2**attempt))); continue; }
        throw new Error("paper_market_rate_limited_or_unavailable");
      }
      if (!upstream.ok) throw new Error("paper_market_http_error");
      const value=await upstream.json();
      if (value===null || value===undefined) throw new Error("paper_market_payload_empty");
      return value;
    } catch (error) {
      if (attempt===2) throw new Error(endpoint+"_FETCH_FAILED");
      if (error instanceof Error && /paper_market_http_error|paper_market_payload_empty/.test(error.message)) throw error;
      await new Promise((resolve)=>setTimeout(resolve,250*(2**attempt)));
    }
  }
  throw new Error(endpoint+"_UNAVAILABLE");
}

async function fetchPaperEntryMarket(symbol: string, expectedPrice: number, notionalUsd: number): Promise<{ price: number; spread_bps: number; depth_usd: number; observed_at: string }> {
  if (!/^[A-Z0-9]{5,20}$/.test(symbol) || !Number.isFinite(expectedPrice) || expectedPrice <= 0) {
    throw new Error("paper_market_input_invalid");
  }
  const source=resolveFuturesSource({
    RADAR_BINANCE_FUTURES_BASE:Deno.env.get("RADAR_BINANCE_FUTURES_BASE"),
    RADAR_BINANCE_FUTURES_MODE:Deno.env.get("RADAR_BINANCE_FUTURES_MODE"),
  });
  const [priceRow,book,depth]=await Promise.all([
    fetchPaperJson(futuresUrl(source,"/fapi/v1/premiumIndex",{symbol}),"PAPER_MARK_PRICE"),
    fetchPaperJson(futuresUrl(source,"/fapi/v1/ticker/bookTicker",{symbol}),"PAPER_BOOK"),
    fetchPaperJson(futuresUrl(source,"/fapi/v1/depth",{symbol,limit:"20"}),"PAPER_DEPTH"),
  ]);
  const price=Number((priceRow as Record<string,unknown>)?.markPrice);
  const bid=Number((book as Record<string,unknown>)?.bidPrice);
  const ask=Number((book as Record<string,unknown>)?.askPrice);
  if (![price,bid,ask].every(Number.isFinite) || price<=0 || bid<=0 || ask<bid) {
    throw new Error("paper_public_market_invalid");
  }
  const spreadBps=((ask-bid)/((ask+bid)/2))*10000;
  const rows=(value:unknown)=>Array.isArray(value)?value:[];
  const depthUsd=[...rows((depth as Record<string,unknown>)?.bids),...rows((depth as Record<string,unknown>)?.asks)]
    .reduce((sum,row)=>{
      if(!Array.isArray(row)||row.length<2)return sum;
      const levelPrice=Number(row[0]),quantity=Number(row[1]);
      if(!Number.isFinite(levelPrice)||!Number.isFinite(quantity)||levelPrice<=0||quantity<=0
        ||Math.abs(levelPrice-price)/price>0.005)return sum;
      return sum+levelPrice*quantity;
    },0);
  if(Math.abs(price-expectedPrice)/expectedPrice>0.005)throw new Error("paper_entry_price_drift");
  if(spreadBps>20)throw new Error("paper_spread_limit_exceeded");
  if(depthUsd<Math.max(10000,notionalUsd*5))throw new Error("paper_orderbook_depth_insufficient");
  return {price,spread_bps:spreadBps,depth_usd:depthUsd,observed_at:new Date().toISOString()};
}

async function fetchPaperMark(symbol:string):Promise<number>{
  if(!/^[A-Z0-9]{5,20}$/.test(symbol))throw new Error("paper_monitor_symbol_invalid");
  const source=resolveFuturesSource({
    RADAR_BINANCE_FUTURES_BASE:Deno.env.get("RADAR_BINANCE_FUTURES_BASE"),
    RADAR_BINANCE_FUTURES_MODE:Deno.env.get("RADAR_BINANCE_FUTURES_MODE"),
  });
  const body=await fetchPaperJson(futuresUrl(source,"/fapi/v1/premiumIndex",{symbol}),"PAPER_MONITOR_MARK_PRICE") as Record<string,unknown>;
  const price=Number(body.markPrice);
  if(!Number.isFinite(price)||price<=0)throw new Error("paper_monitor_mark_invalid");
  return price;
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
    p_allow_paper: PAPER_WORKER_ENABLED,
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
  let paperEnqueueDecisionId: string | null = null;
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
      if (!PAPER_WORKER_ENABLED || !task.assigned_agent_id) throw new Error("paper_worker_disabled_or_unassigned");
      const parsed = JSON.parse(task.input_ref ?? "{}") as Record<string, unknown>;
      if (parsed.schema_version !== "paper-proposal.v1" || typeof parsed.decision_id !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.decision_id)) {
        throw new Error("paper_proposal_task_contract_invalid");
      }
      const { data: rawDecision, error: decisionError } = await db.rpc("nexus_paper_mvp_get_proposal", {
        p_decision_id: parsed.decision_id,
      });
      if (decisionError || !rawDecision || typeof rawDecision !== "object") throw new Error("paper_proposal_load_failed");
      const sized = sizeAcceptedDecision(rawDecision, PAPER_MVP_CONFIG);
      if (!sized.ok) throw new Error("paper_risk_denied:" + sized.reasons.join(","));
      const normalised = normaliseProposalFile(sized.decision);
      if (!normalised.ok) throw new Error("paper_proposal_invalid:" + normalised.reasons.join(","));
      const proposal = normalised.proposal;
      const market = await fetchPaperEntryMarket(proposal.symbol, proposal.reference_price, proposal.notional_usd);
      const plan = {
        id: "paper-" + parsed.decision_id,
        symbol: proposal.symbol, side: proposal.side,
        entry_price: proposal.reference_price, entry_quantity: proposal.quantity,
        notional_usd: proposal.notional_usd, stop_loss_price: proposal.stop_loss_price,
        tp1_price: proposal.tp1_price, tp2_price: proposal.tp2_price, tp3_price: proposal.tp3_price,
        provenance_ref: proposal.provenance_ref,
        market_snapshot: market,
      };
      const { data: opened, error: openError } = await db.rpc("nexus_paper_mvp_open_plan_with_fill", {
        p_task_id: task.id, p_worker: worker, p_fencing_token: task.fencing_token, p_plan: plan,
      });
      if (openError || !opened || typeof opened !== "object"
        || (opened as Record<string, unknown>).status !== "opened") {
        throw new Error("paper_virtual_entry_commit_failed");
      }
      detail = "paper.entry:" + JSON.stringify({
        plan_id: plan.id, symbol: proposal.symbol, side: proposal.side,
        reference_price: proposal.reference_price, market_price: market.price,
        spread_bps: market.spread_bps, depth_usd: market.depth_usd,
        quantity: proposal.quantity, notional_usd: proposal.notional_usd,
        entry_fill_id: (opened as Record<string, unknown>).entry_fill_id,
      });
      succeeded = true;
    } else if (task.task_type === "paper.monitor") {
      if (!PAPER_WORKER_ENABLED || !task.assigned_agent_id) throw new Error("paper_monitor_disabled_or_unassigned");
      const { data: rawPlans, error: plansError } = await db.rpc("nexus_paper_mvp_open_plans");
      if (plansError || !Array.isArray(rawPlans)) throw new Error("paper_monitor_open_plans_unavailable");
      const symbols = [...new Set(rawPlans.map((item) => {
        const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
        return typeof row.symbol === "string" ? row.symbol : "";
      }).filter((symbol) => /^[A-Z0-9]{5,20}$/.test(symbol)))];
      const marks: Record<string, number> = {};
      // A missing public mark must not kill the monitor chain. The SQL cycle
      // skips unmarked symbols, records no synthetic exit, and requeues itself
      // while any virtual position remains open.
      for (const symbol of symbols) {
        try { marks[symbol] = await fetchPaperMark(symbol); } catch { /* keep this symbol unmarked for this cycle */ }
      }
      const { data: monitored, error: monitorError } = await db.rpc("nexus_paper_mvp_monitor_cycle", {
        p_task_id: task.id, p_worker: worker, p_fencing_token: task.fencing_token, p_marks: marks,
      });
      if (monitorError || !monitored || typeof monitored !== "object"
        || (monitored as Record<string, unknown>).status !== "processed") {
        throw new Error("paper_monitor_cycle_failed");
      }
      detail = "paper.monitor:" + JSON.stringify(monitored);
      succeeded = true;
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
        // Public USD-M market data uses the environment-configured, allowlisted source
        // (same helper as nexus-quant-agent and paper marks). No hardcoded exchange host.
        const scanSource = resolveFuturesSource({
          RADAR_BINANCE_FUTURES_BASE: Deno.env.get("RADAR_BINANCE_FUTURES_BASE"),
          RADAR_BINANCE_FUTURES_MODE: Deno.env.get("RADAR_BINANCE_FUTURES_MODE"),
        });
        // exchangeInfo from the allowlisted proxy returns the full USDT-M contract list;
        // ticker/24hr requires an explicit symbol on that proxy, so rotate over a bounded
        // slice of eligible perpetuals and fetch per-symbol 24h tickers (never a
        // parameterless universe request). No hardcoded host, no unbounded work.
        const exchangeResponse = await fetch(futuresUrl(scanSource, "/fapi/v1/exchangeInfo", { symbol: "BTCUSDT" }), {
          headers: { accept: "application/json", "cache-control": "no-cache" },
          signal: AbortSignal.timeout(12000),
        });
        if (!exchangeResponse.ok) throw new Error("binance_public_market_unavailable");
        const exchangeInfo = await exchangeResponse.json() as { symbols: Array<Record<string, unknown>> };
        const eligible = Array.isArray(exchangeInfo.symbols)
          ? exchangeInfo.symbols.filter((item) => item.status === "TRADING"
            && item.contractType === "PERPETUAL" && item.quoteAsset === "USDT"
            && item.marginAsset === "USDT" && typeof item.symbol === "string"
            && /^[A-Z0-9]{2,15}USDT$/.test(String(item.symbol)))
            .map((item) => String(item.symbol))
          : [];
        if (eligible.length === 0) throw new Error("binance_public_universe_empty");
        const UNIVERSE_SLICE = 25;
        const offset = Number.isInteger(parsed.universe_offset) ? Math.max(0, Number(parsed.universe_offset)) : 0;
        const start = offset % eligible.length;
        const slice = Array.from({ length: Math.min(UNIVERSE_SLICE, eligible.length) },
          (_, index) => eligible[(start + index) % eligible.length]);
        const tickers = (await mapBounded(slice, 5, async (sym) => {
          try {
            const response = await fetch(futuresUrl(scanSource, "/fapi/v1/ticker/24hr", { symbol: sym }), {
              headers: { accept: "application/json", "cache-control": "no-cache" },
              signal: AbortSignal.timeout(8000),
            });
            if (!response.ok) return null;
            const row = await response.json();
            return row && typeof row === "object" && !Array.isArray(row) ? row : null;
          } catch { return null; }
        })).filter((row): row is Record<string, unknown> => row !== null);
        if (tickers.length === 0) throw new Error("binance_public_market_unavailable");
        const candidates = selectUsdmPerpetualUniverse({
          exchangeInfo, tickers, maxSymbols: 5, offset: 0,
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
            const endpoint = futuresUrl(scanSource, "/fapi/v1/klines", {
              symbol: candidate.symbol, interval: timeframeMeta.interval, limit: "120",
            });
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
            exchange: "binance_usdm", source: "public_rest_env_configured", volume_window: "24h",
            min_quote_volume_usd: 5000000, universe_limit: 5, universe_slice_size: UNIVERSE_SLICE,
            universe_symbols_sampled: slice.length, universe_tickers_ok: tickers.length,
            timeframe, interval: timeframeMeta.interval, kline_limit: 120,
            universe_offset: offset,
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
        // Must match ALLOWED_TIMEFRAMES in nexus-quant-agent and ICT_TIMEFRAMES (incl. W1).
        if (!new Set(["M5", "M15", "M30", "H1", "H4", "D1", "W1"]).has(timeframe)) {
          throw new Error("quant_timeframe_missing_or_invalid");
        }
        const result = await callQuantAgent({
          symbol, timeframe, task_id: task.id, worker, fencing_token: task.fencing_token,
        });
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
        paperEnqueueDecisionId = ictDecision?.decision_status === "ACCEPTED"
          && typeof ictDecision.decision_id === "string" ? ictDecision.decision_id : null;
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
          // The deployed nexus-quant-agent requires the caller's live task lease.
          quantResult = await callQuantAgent({
            symbol, timeframe, task_id: task.id, worker, fencing_token: task.fencing_token,
          });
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

  if (succeeded && task.task_type === "quant.analyze" && paperEnqueueDecisionId) {
    const { data: enqueueResult, error: enqueueError } = await db.rpc("nexus_enqueue_paper_proposal", {
      p_decision_id: paperEnqueueDecisionId,
    });
    if (enqueueError || !enqueueResult || typeof enqueueResult !== "object") {
      detail += ";paper_proposal_enqueue=denied";
    } else {
      const enqueueStatus = (enqueueResult as Record<string, unknown>).status;
      detail += ";paper_proposal_enqueue=" + String(enqueueStatus ?? "denied");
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
