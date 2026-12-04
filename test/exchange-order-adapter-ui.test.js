'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const html=fs.readFileSync(require.resolve('../public/trading.html'),'utf8');
const js=fs.readFileSync(require.resolve('../public/trading.js'),'utf8');
test('Exchange Hub displays Testnet-only adapter status and its safety gates',()=>{
 assert.match(html,/id="order-adapter-status"/);
 assert.match(html,/id="order-adapter-details"/);
 assert.match(html,/id="order-adapter-note"/);
 assert.match(js,/renderOrderAdapterStatus/);
 assert.match(js,/exchangeConfigs\.binance && exchangeConfigs\.binance\.order_adapter/);
 assert.match(js,/Testnet credentials/i);
 assert.match(js,/live_orders_supported/);
 assert.match(js,/live_trading_enabled/);
 assert.match(js,/tidak ada order yang dikirim/i);
 assert.doesNotMatch(js,/api\/exchanges\/binance\/testnet\/orders/);
});

test('Exchange Hub browser script parses successfully',()=>{
 const file=path.join(__dirname,'../public/trading.js');
 const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||'trading.js syntax check failed');
});
