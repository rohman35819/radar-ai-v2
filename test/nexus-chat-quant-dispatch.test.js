'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/nexus-chat/index.ts'),'utf8');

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
  assert.match(source,/quant_signal_mode:"PROPOSAL_ONLY_NO_ORDERS"/);
  assert.match(source,/action==="quant_analyze"/);
  assert.match(source,/action==="quant_task_status"/);
  assert.match(source,/nexus_get_task_status/);
  assert.match(source,/Math\\.floor\\(Date\\.now\\(\\)\\/300000\\)/);
  assert.match(source,/one owner\/symbol\/timeframe dispatch per five-minute bucket/i);
  assert.match(source,/action==="quant_analyze"/);
  assert.match(source,/action==="quant_task_status"/);
  assert.match(source,/nexus_get_task_status/);
  assert.match(source,/exchange_order_adapter:"NOT_REGISTERED_OR_AUTHORIZED_IN_NEXUS"/);
  assert.match(source,/exchange_credentials:"NO_NEXUS_SCOPED_ORDER_CREDENTIALS_VERIFIED"/);
  assert.match(source,/live_orders:"OFF",withdrawals:"PROHIBITED"/);
});

test('NEXUS chat does not submit exchange orders from LLM output',()=>{
  assert.doesNotMatch(source,/functions\/v1\/.*exchange.*order/i);
  assert.doesNotMatch(source,/nexus_enqueue_task\(\{[^}]*exchange\.testnet_order/s);
});
