'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const html=fs.readFileSync(require.resolve('../public/quant.html'),'utf8');
const js=fs.readFileSync(require.resolve('../public/quant-nexus.js'),'utf8');
test('Quant workspace exposes the authenticated NEXUS Task Queue analysis panel',()=>{
 assert.match(html,/id="nexus-quant-bridge"/);
 assert.match(html,/id="nexus-quant-run"/);
 assert.match(html,/id="nexus-exchange-preflight"/);
 assert.match(html,/id="nexus-exchange-preflight-status"/);
 assert.match(html,/quant-nexus\.js/);
 assert.match(html,/BTCUSDT/);
 assert.match(html,/ETHUSDT/);
});
test('Quant UI uses the existing NEXUS session and owner-authenticated task actions',()=>{
 assert.match(js,/radar-nexus-session-v1/);
 assert.match(js,/action:'quant_analyze'/);
 assert.match(js,/action:'quant_task_status'/);
 assert.match(js,/action:'exchange_preflight'/);
 assert.match(js,/action:'exchange_preflight_status'/);
 assert.match(js,/exchange\.preflight:/);
 assert.match(js,/functions\/v1\/nexus-chat/);
 assert.match(js,/proposal only/i);
 assert.match(js,/Testnet, live trading dan withdrawal tetap OFF/);
 assert.doesNotMatch(js,/exchange\/orders|api\/exchanges\/binance/);
});
