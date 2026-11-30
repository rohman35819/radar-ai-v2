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

test('Quant strategy registry exposes the existing research modules without claiming validation',()=>{
 for(const name of ['pair_trading.py','pca_factors.py','quant_advanced.py','backtest_engine.py','run_quant_pipeline.py'])assert.ok(html.includes(name),name);
 assert.match(html,/RESEARCH ONLY/);
 assert.match(html,/NOT PAPER EXECUTION/);
});
test('Quant workspace exposes the theoretical BSM Greeks calculator and microstructure reference',()=>{
 assert.match(html,/id="greeks-calculate"/);
 assert.match(html,/id="greeks-result"/);
 assert.match(html,/Market microstructure/i);
 assert.match(js,/api\/quant\/greeks/);
 assert.match(server,/url\.pathname === '\/api\/quant\/greeks'/);
 assert.match(server,/calculateOptionGreeks/);
});
test('Greeks API validates numeric inputs and remains a theoretical model endpoint',()=>{
 assert.match(server,/INVALID_GREEKS_INPUT/);
 assert.match(server,/withdrawal_enabled: false/);
 assert.match(server,/order_submission_enabled: false/);
});

const quantModels=require('../lib/quant-models');

test('Quant Formula Lab exposes calculators for the advanced research families',()=>{
 assert.match(html,/id="formula-lab"/);
 for(const model of ['correlation','zscore','pca','volatility','momentum','pairs','ou','hawkes','kelly','options','risk_neutral_density'])assert.ok(html.includes('value="'+model+'"'),model);
 assert.match(js,/api\/quant\/models\/calculate/);
 assert.match(server,/url\.pathname === '\/api\/quant\/models\/calculate'/);
});

test('Quant model API calculators return diagnostics without trade authorization',()=>{
 const correlation=quantModels.calculateQuantModel({model:'correlation',x:[1,2,3],y:[2,4,6]});
 assert.equal(correlation.result.pearsonR,1);
 assert.equal(correlation.authorization,'RESEARCH_ONLY_NOT_TRADE_AUTHORIZATION');
 const pairs=quantModels.calculateQuantModel({model:'pairs',pricesA:Array.from({length:20},(_,i)=>100+i),pricesB:Array.from({length:20},(_,i)=>50+i*.5),zscoreWindow:10});
 assert.equal(pairs.result.cointegrationTested,false);
 assert.match(pairs.result.status,/COINTEGRATION_NOT_TESTED/);
 const ou=quantModels.calculateQuantModel({model:'ou',spread:Array.from({length:40},(_,i)=>Math.sin(i*.3))});
 assert.ok(Object.hasOwn(ou.result,'halfLifeBars'));
 const hawkes=quantModels.calculateQuantModel({model:'hawkes',eventTimes:[.2,.7,1.4],horizon:2,mu:.5,alpha:.4,beta:1});
 assert.equal(hawkes.result.branchingRatio,.4);
 const kelly=quantModels.calculateQuantModel({model:'kelly',winProbability:.6,netWinLossRatio:1,fraction:.25});
 assert.ok(Math.abs(kelly.result.fractionalKelly-.05)<1e-12);
});

test('Quant model API validates arrays, options and density inputs',()=>{
 assert.throws(()=>quantModels.calculateQuantModel({model:'correlation',x:[1,2],y:[1]}));
 assert.throws(()=>quantModels.calculateQuantModel({model:'hawkes',eventTimes:[1,1],horizon:2,mu:.5,alpha:.2,beta:1}));
 assert.throws(()=>quantModels.calculateQuantModel({model:'options',spot:100,strike:100,timeToExpiryYears:1,volatility:.2,optionType:'call',marketPrice:100}));
 assert.throws(()=>quantModels.calculateQuantModel({model:'risk_neutral_density',strikes:[1,2,4],callPrices:[3,2,1],rate:0,timeToExpiryYears:1}));
});

test('Quant Formula Lab includes z-score and PCA calculations',()=>{
 const z=quantModels.calculateQuantModel({model:'zscore',values:[1,2,3,4,5],window:5});
 assert.ok(Number.isFinite(z.result.zScore));
 const p=quantModels.calculateQuantModel({model:'pca',returns:[[1,2],[2,4],[3,6],[4,8]],nComponents:2});
 assert.equal(p.result.assets,2);
 assert.ok(p.result.explainedVarianceRatio[0]>.99);
});

test('Formula Lab assets use cache-busted versions',()=>{
 assert.match(html,/quant\.css\?v=3/);
 assert.match(html,/quant\.js\?v=2/);
});

test('Quant Canvas is the primary visual with compact overlays and unchanged controls',()=>{
 const bundle=fs.readFileSync(require.resolve('../public/quant-live.js'),'utf8');
 const canvasAt=html.indexOf('id="market-pulse"');
 const statsAt=html.indexOf('class="quant-stats"');
 assert.ok(canvasAt>0&&statsAt>canvasAt,'canvas harus tampil sebelum panel status');
 assert.match(html,/id="quant-live-host"/);
 assert.match(html,/href="#market-pulse"/);
 assert.match(html,/quant-canvas-section/);
 assert.match(html,/<script type="module" src="\/quant-live\.js\?v=2"><\/script>/);
 assert.match(html,/<script src="\/quant\.js\?v=2"><\/script>/);
 assert.match(html,/LIVE TRADING OFF/);
 assert.match(bundle,/nq-overlay-tf/);
 assert.match(bundle,/nq-overlay-coins/);
 assert.match(bundle,/nq-overlay-registry/);
 assert.match(bundle,/nq-overlay-log/);
 assert.match(bundle,/TIDAK ADA SINYAL BARU DIBUKA/);
 assert.match(bundle,/FORMULA AKTIF/);
 assert.match(bundle,/engine\.registerFormula\(\{ id, name, category, weight, evaluate \}\)/);
 assert.doesNotMatch(bundle,/nq-formulas/);
 assert.ok(bundle.length>1000);
 assert.doesNotMatch(bundle,/^\s*import\s/m);
 assert.doesNotMatch(bundle,/require\(/);
 assert.doesNotMatch(bundle,/api[_-]?key|password|private[_-]?key/i);
 assert.match(bundle,/\/api\/quant\/binance/);
});

test('Server exposes only an allowlisted read-only Binance public proxy',()=>{
 assert.match(server,/require\('\.\/lib\/quant-binance-proxy'\)/);
 assert.match(server,/url\.pathname === '\/api\/quant\/binance'/);
 assert.match(server,/buildPublicFuturesRequest\(url\.searchParams\)/);
 assert.match(server,/QUANT_BINANCE_UNAVAILABLE/);
 assert.match(server,/live_execution_enabled: false/);
 assert.match(server,/withdrawal_enabled: false/);
});
