'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(require.resolve('../public/quant.html'),'utf8');
const js=fs.readFileSync(require.resolve('../public/quant.js'),'utf8');
const server=fs.readFileSync(require.resolve('../server.js'),'utf8');
test('Quant Trading workspace is linked from main dashboard',()=>{
 const main=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
 assert.match(main,/href="\/quant\.html"/);
 assert.match(html,/<title>Quant Trading/);
});
test('Quant workspace exposes research, strategy, validation, paper, risk and process areas',()=>{
 for(const id of ['research','strategies','validation','paper','risk','activity'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(html,/Statistical Arbitrage \/ Pairs Trading/);
 assert.match(html,/LIVE LOCKED/);
 assert.equal((html.match(/<section id=\"nexus-quant-bridge\"/g)||[]).length,1,'Quant NEXUS bridge must not be duplicated');
 assert.equal((html.match(/quant-nexus\\.js/g)||[]).length,1,'NEXUS browser bridge must be loaded once');
 assert.match(html,/id=\"nexus-exchange-preflight\"/);
});
test('Research execution remains locked until backend job runtime and artifact store are built',()=>{
 assert.match(html,/<button id="quant-run"[^>]*disabled/);
 assert.doesNotMatch(js,/quant-run['"]\)\.disabled\s*=\s*false/);
 assert.match(server,/research_job_api_enabled: false/);
 assert.match(server,/artifact_store_enabled: false/);
});
test('Quant API reports engine source presence separately from runtime and trading state',()=>{
 assert.match(server,/url\.pathname === '\/api\/quant\/status'/);
 for(const flag of ['research_runtime_ready: false','worker_running: false','scheduler_running: false','live_execution_enabled: false','order_submission_enabled: false','withdrawal_enabled: false'])assert.match(server,new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 assert.match(server,/pair_trading:/);
 assert.match(server,/options_greeks:/);
 assert.ok(server.includes("url.pathname === '/api/quant/greeks'"));
});
