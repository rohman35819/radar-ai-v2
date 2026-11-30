'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(require.resolve('../public/quant.html'),'utf8');
const js=fs.readFileSync(require.resolve('../public/quant.js'),'utf8');
const server=fs.readFileSync(require.resolve('../server.js'),'utf8');

test('Quant Trading workspace is linked from the main dashboard',()=>{
 const main=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
 assert.match(main,/href="\/quant\.html"/);
 assert.match(html,/<title>Quant Trading/);
});

test('Quant workspace shows distinct research, validation, paper, risk and process sections',()=>{
 for(const id of ['research','strategies','validation','paper','risk','activity'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(html,/Process log/);
 assert.match(html,/LIVE LOCKED/);
});

test('Quant run control stays disabled until a tested execution endpoint exists',()=>{
 assert.match(html,/<button id="quant-run"[^>]*disabled/);
 assert.doesNotMatch(js,/quant-run['"]\)\.disabled\s*=\s*false/);
 assert.match(js,/fetch\('\/api\/quant\/status'/);
});

test('Quant status API reports source presence without claiming active execution',()=>{
 assert.match(server,/url\.pathname === '\/api\/quant\/status'/);
 assert.match(server,/research_runtime_ready: false/);
 assert.match(server,/worker_running: false/);
 assert.match(server,/scheduler_running: false/);
 assert.match(server,/live_execution_enabled: false/);
 assert.match(server,/order_submission_enabled: false/);
 assert.match(server,/withdrawal_enabled: false/);
});
