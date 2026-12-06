'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/nexus-chat/index.ts'),'utf8');
const statusSource=fs.readFileSync(path.join(__dirname,'../supabase/functions/nexus-chat/platform-status.mjs'),'utf8');

test('NEXUS routes quant requests through the durable task queue and runtime worker',()=>{
  assert.match(source,/quantRunRequested=/);
  assert.match(source,/db\.rpc\("nexus_enqueue_task"/);
  assert.match(source,/p_task_type:"quant\.analyze"/);
  assert.match(source,/functions\/v1\/nexus-agent-runtime/);
  assert.match(source,/action:"worker_tick"/);
});

test('NEXUS treats deterministic SL/TP output as a proposal and never as an order',()=>{
  assert.match(source,/SIGNAL_READY proposal with reference entry and SL\/TP levels/);
  assert.match(source,/does not authorize execution/);
  assert.match(statusSource,/quant_signal_mode:\s*"PROPOSAL_ONLY_NO_ORDERS"/);
  assert.match(source,/action==="quant_analyze"/);
  assert.match(source,/action==="quant_task_status"/);
  assert.match(source,/nexus_get_task_status/);
  assert.match(source,/Math\.floor\(Date\.now\(\)\/300000\)/);
  assert.match(source,/one owner\/symbol\/timeframe dispatch per five-minute bucket/i);
  assert.match(source,/action==="quant_analyze"/);
  assert.match(source,/action==="quant_task_status"/);
  assert.match(source,/nexus_get_task_status/);
  assert.match(statusSource,/exchange_order_adapter:\s*"TESTNET_ONLY_READ_ONLY_PREFLIGHT_AVAILABLE_NO_ORDER_DISPATCH"/);
  assert.match(statusSource,/exchange_preflight_mode:\s*"READ_ONLY_PREFLIGHT_ONLY_NO_ORDERS"/);
  assert.match(statusSource,/exchange_credentials:\s*"NO_NEXUS_SCOPED_ORDER_CREDENTIALS_VERIFIED"/);
  assert.match(statusSource,/live_orders:\s*"OFF"/);
  assert.match(statusSource,/withdrawals:\s*"PROHIBITED"/);
  assert.match(source,/action==="exchange_preflight"/);
  assert.match(source,/action==="exchange_preflight_status"/);
  assert.match(source,/nexus_get_exchange_preflight_status/);
  assert.match(source,/kind:"exchange_preflight"/);
  assert.match(source,/p_task_type:"system\.healthcheck"/);
  assert.match(source,/Math\.floor\(Date\.now\(\)\/300000\)/);
  assert.doesNotMatch(source,/api\/exchanges\/binance\/testnet\/orders/);
  assert.equal((source.match(/if\(action==="quant_analyze"\)/g)||[]).length,1);
  assert.equal((source.match(/if\(action==="quant_task_status"\)/g)||[]).length,1);
});

test('NEXUS chat does not submit exchange orders from LLM output',()=>{
  assert.doesNotMatch(source,/functions\/v1\/.*exchange.*order/i);
  assert.doesNotMatch(source,/nexus_enqueue_task\(\{[^}]*exchange\.testnet_order/s);
});

test('NEXUS does not dispatch merely because a message mentions trading automation',()=>{
  assert.match(source,/extractQuantRequest\(content,prior/);
  assert.match(source,/QUANT RESULT DELIVERY POLICY/);
  assert.match(source,/Never promise to notify later/);
});
test('NEXUS validates explicit symbol and timeframe and returns task status metadata',()=>{
  assert.match(source,/quantRequest\.symbol/);
  assert.match(source,/quantRequest\.timeframe/);
  assert.match(source,/quant_task_id:quantTaskId/);
  assert.match(source,/nexus_get_task_status/);
});
