import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const read=(file)=>fs.readFileSync(path.join(process.cwd(),file),"utf8");

test("NEXUS queues only explicit Quant analysis requests",()=>{
 const chat=read("supabase/functions/nexus-chat/index.ts");
 assert.match(chat,/quantRunRequested/);
 assert.match(chat,/p_task_type:"quant\.analyze"/);
 assert.match(chat,/nexus-agent-runtime/);
 assert.match(chat,/SERVER-VERIFIED QUANT DISPATCH/);
});

test("canonical worker requires an assigned Quant agent and calls the server-side runner",()=>{
 const runtime=read("supabase/functions/nexus-agent-runtime/index.ts");
 assert.match(runtime,/"quant\.analyze"/);
 assert.match(runtime,/assigned_agent_id/);
 assert.match(runtime,/nexus-quant-agent/);
});

test("Quant runner persists source-bar-deduplicated history and keeps signals research-only",()=>{
 const agent=read("supabase/functions/nexus-quant-agent/index.ts");
 assert.match(agent,/createDefaultEngine/);
 assert.doesNotMatch(agent,/binance\.com\/fapi\/v1/);
 assert.match(agent,/resolveFuturesSource/);
 assert.match(agent,/RADAR_BINANCE_FUTURES_BASE/);
 assert.match(agent,/nexus_load_quant_formula_history/);
 assert.match(agent,/nexus_save_quant_formula_history/);
 assert.match(agent,/recordHistory: isNewSourceBar/);
 assert.match(agent,/WARMUP_REQUIRED/);
 assert.match(agent,/RESEARCH_SIGNAL/);
 assert.doesNotMatch(agent,/SIGNAL_CONFIRMED/);
 assert.match(agent,/orders_created: false/);
 assert.match(agent,/withdrawal: false/);
 assert.doesNotMatch(agent,/\/fapi\/v1\/order|\/withdraw|apiKey|secretKey/i);
});

test("migration restricts Quant agent to proposal-only public research",()=>{
 const sql=read("supabase/nexus-migrations/20261204_0008_nexus_quant_agent_dispatch.sql");
 assert.match(sql,/'quant\.analyze'/);
 assert.match(sql,/"execute_trade":false/);
 assert.match(sql,/"propose_signal":false/);
 assert.match(sql,/"withdraw":false/);
 assert.match(sql,/autonomy_stage=1/);
 assert.match(sql,/then 3 else 1 end/);
});


test("NEXUS injects a live server-verified agent/queue/exchange snapshot",()=>{
 const chat=read("supabase/functions/nexus-chat/index.ts");
 const status=read("supabase/functions/nexus-chat/platform-status.mjs");
 assert.match(chat,/nexus_owner_scoped_platform_overview/);
 assert.doesNotMatch(chat,/db\.rpc\("nexus_agent_platform_overview"/);
 assert.match(chat,/SERVER-VERIFIED PLATFORM STATUS/);
 assert.match(chat,/NOT_REGISTERED_OR_AUTHORIZED_IN_NEXUS/);
 assert.match(chat,/Do not ask the owner to choose or invent a division/);
 assert.match(status,/NO_NEXUS_SCOPED_ORDER_CREDENTIALS_VERIFIED/);
});
test("NEXUS dispatch intent recognizes explicit connect Quant automation requests",()=>{
 const parser=read("supabase/functions/nexus-chat/quant-request.mjs");
 assert.match(parser,/sambungkan|hubungkan/);
 assert.match(parser,/otomatisasi/);
 assert.match(parser,/symbol_or_timeframe_missing/);
});


test("NEXUS Quant runtime registers the complete Batch 42-45 formula slice", async () => {
  const runtime = await import("../supabase/functions/nexus-quant-agent/quant/quantEngine.ts");
  const ids = runtime.createDefaultEngine().listFormulas().map((formula) => formula.id);
  assert.equal(ids.length, 200);
  for (const id of ["total_least_squares_hedge_ratio_sizing","rolling_beta_hedge_ratio_sizing","phillips_perron_stationarity_risk_filter","zivot_andrews_stationarity_risk_filter","har_realized_volatility_signal","dcc_garch_correlation_risk_filter"]) assert.ok(ids.includes(id), `NEXUS Quant runtime missing ${id}`);
});
