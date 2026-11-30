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
 assert.match(html,/quant\.css\?v=2/);
 assert.match(html,/quant\.js\?v=2/);
});

test('Volatility Suite calculates OHLC range estimators and rejects invalid candle geometry',()=>{
 const result=quantModels.calculateQuantModel({model:'volatility',
  opens:[100,101,100.5,102,101.2,103],highs:[102,102,102,103,103,105],
  lows:[99,100,99.8,100,100,102],closes:[101,100.5,102,101.2,103,104],periodsPerYear:105120});
 for(const key of ['atr','atrPercent','parkinsonVolatilityPerBar','garmanKlassVolatilityPerBar','yangZhangVolatilityPerBar','annualizedYangZhangVolatility']) {
  assert.ok(Number.isFinite(result.result[key]) && result.result[key]>=0,key);
 }
 assert.match(result.result.status,/OHLC_VOLATILITY_RESEARCH_ONLY/);
 assert.throws(()=>quantModels.calculateQuantModel({model:'volatility',opens:[100,101,102],highs:[99,102,103],lows:[98,100,101],closes:[101,102,102]}),/Invalid OHLC/);
});
test('Quant Formula Lab exposes the expanded OHLC volatility suite in its selector and example',()=>{
 assert.match(html,/Volatility Suite · OHLC/);
 assert.match(js,/yangZhangVolatilityPerBar/);
 assert.match(js,/highs:\[/);
 assert.match(html,/quant\.js\?v=3/);
});
