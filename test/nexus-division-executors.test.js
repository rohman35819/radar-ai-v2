import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const { executeDivisionTask, EXECUTION_SCHEMA } = await import(
  path.resolve(dir, '../supabase/functions/nexus-agent-runtime/division-executors.mjs')
);

const base=(code)=>({division_code:code,task_type:'division.audit',goal:'audit aman',correlation_id:'corr-1'});
const health={runtime:{worker_enabled:true,paused:false,kill_switch:false,daily_budget_usd:0,max_concurrency:1,autonomy_stage:1},divisions:Array.from({length:8},(_,i)=>({
 division_code:String(i+1).padStart(2,'0'),agents:1,agent_status:'approved',
 last_task_status:'succeeded',last_result_at:'2026-12-06T00:00:00Z',failed_tasks_24h:0,
 pending_escalations:0,messages_24h:2,
}))};

test('every division returns bounded, proposal-only structured output',()=>{
 const ctx={publicHeaders:{'strict-transport-security':'max-age=1'},publicHtml:'<html><a href="/nexus">nexus</a><a href="/market">market</a><script src="/app.js?v=v2.3"></script></html>',
  exchangeStatus:{status:'success',exchanges:{binance:{order_adapter:{environment:'testnet',configured:false,enabled:false,ready:false,live_orders_supported:false,live_trading_enabled:false}}}},
  quantResult:{status:'analysis_complete',snapshot:{signal_state:'NO_SIGNAL',direction:'NEUTRAL',risk_filter_strength:0.4},engine:{formula_count:186,evaluated_count:134,history_ready_count:127}},
  health,memoryStats:{approved:10,division_records:8,shared:1,stale:0},
  knowledgeDocs:[{title:'free tools',source_uri:'nexus://doc'}]};
 for(let i=1;i<=8;i++){
  const out=executeDivisionTask(base(String(i).padStart(2,'0')),ctx);
  assert.equal(out.schema_version,EXECUTION_SCHEMA);
  assert.ok(['EXECUTED_PROPOSAL','INSUFFICIENT_DATA'].includes(out.status));
  assert.ok(out.findings.length<=8&&out.recommendations.length<=8&&out.blockers.length<=8);
  assert.equal(out.safety.mode,'OBSERVE_PROPOSE_ONLY');
  for(const key of ['merge_code','deploy','change_permissions','read_secrets','execute_trade','withdraw'])assert.equal(out.safety[key],false);
 }
});

test('division 01 derives findings from real security headers',()=>{
 const missing=executeDivisionTask(base('01'),{publicHeaders:{}});
 assert.equal(missing.status,'EXECUTED_PROPOSAL');
 assert.ok(missing.findings.some(f=>f.code==='HSTS_MISSING'));
 assert.ok(missing.findings.some(f=>f.code==='CSP_MISSING'));
 const present=executeDivisionTask(base('01'),{publicHeaders:{'strict-transport-security':'max-age=1','content-security-policy':"default-src 'self'",'x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
 assert.equal(present.findings.length,0);
 assert.equal(executeDivisionTask(base('01'),{}).status,'INSUFFICIENT_DATA');
});

test('division 02 detects stale asset references from the live page',()=>{
 const out=executeDivisionTask(base('02'),{publicHtml:'<html><script src="/app.js"></script></html>'});
 assert.ok(out.findings.some(f=>f.code==='ASSET_VERSIONING_MISSING'));
 const versioned=executeDivisionTask(base('02'),{publicHtml:'<html><script src="/app.js?v=v2.3"></script></html>'});
 assert.ok(versioned.findings.some(f=>f.code==='ASSET_VERSIONING_PRESENT'));
});

test('division 03 fails closed on unsafe exchange contract and missing credentials',()=>{
 const out=executeDivisionTask(base('03'),{exchangeStatus:{exchanges:{binance:{order_adapter:{environment:'live',live_orders_supported:true,live_trading_enabled:true,configured:false,enabled:false,ready:false}}}}});
 assert.ok(out.findings.some(f=>f.code==='EXCHANGE_SAFETY_CONTRACT'&&f.severity==='critical'));
 assert.ok(out.blockers.includes('TESTNET_CREDENTIALS_NOT_CONFIGURED'));
});

test('division 04 and 07/08 report insufficient data instead of inventing results',()=>{
 assert.equal(executeDivisionTask(base('04'),{}).status,'INSUFFICIENT_DATA');
 const memoryAudit=executeDivisionTask(base('07'),{memoryStats:{stale:2,approved:3,proposed:1,division_records:8,shared:1,missing_source_ref:1,missing_source_revision:2,missing_provenance:1},memoryRecords:[{source_ref:'nexus://decision/1',source_revision:'abc',sensitivity:'internal',content:'private detail'}]});
 assert.equal(memoryAudit.findings[0].code,'MEMORY_SCOPES');
 assert.ok(memoryAudit.findings.some(f=>f.code==='MEMORY_PROVENANCE_GAPS'));
 assert.ok(!JSON.stringify(memoryAudit).includes('private detail'));
 assert.equal(executeDivisionTask(base('08'),{knowledgeDocs:[]}).status,'INSUFFICIENT_DATA');
 const redacted=executeDivisionTask(base('08'),{knowledgeDocs:[{title:'api key: SECRET123',source_uri:'nexus://doc'}]});
 assert.ok(!JSON.stringify(redacted).includes('SECRET123'));
});

test('division 05 and 06 surface real health gaps without claiming deployment',()=>{
 const degraded=health.divisions.map((d,i)=>i===0?{...d,agents:0,failed_tasks_24h:3,pending_escalations:1}:d);
 const qa=executeDivisionTask(base('05'),{health:{divisions:degraded}});
 assert.ok(qa.findings.some(f=>f.code==='AGENT_MISSING'));
 assert.ok(qa.findings.some(f=>f.code==='RECENT_FAILURES'));
 const platform=executeDivisionTask(base('06'),{health:{...health,divisions:degraded}});
 assert.equal(platform.status,'EXECUTED_PROPOSAL');
 assert.ok(platform.blockers.includes('REGISTRY_INCOMPLETE'));
 assert.ok(platform.findings.some(f=>f.code==='WORKER_CONTROLS'));
 const noControls=executeDivisionTask(base('06'),{health:{divisions:health.divisions}});
 assert.equal(noControls.status,'INSUFFICIENT_DATA');
 assert.ok(noControls.blockers.includes('RUNTIME_CONTROLS_UNAVAILABLE'));
 const unsafe=executeDivisionTask(base('06'),{health:{...health,runtime:{...health.runtime,daily_budget_usd:1}}});
 assert.ok(unsafe.blockers.includes('UNSAFE_RUNTIME_CONTROLS'));
});
