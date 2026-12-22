#!/usr/bin/env node
/** Merge per-symbol checkpoints into final calibration v2 evidence (atomic). */
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.RADAR_CALIB2_DATA_DIR;
const split=JSON.parse(fs.readFileSync(path.join(DIR,'split.json'),'utf8'));
const PROTOCOL='8022ea8adef867588a9a5dfdc2c694c26cb6a35f';
const MONTHS=['2025-05','2025-06','2025-07','2025-08','2025-09','2025-10','2025-11','2025-12'];
const partsDir=path.join(DIR,'parts');
const expected=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string').flatMap(([g,s])=>s.map(x=>g+':'+x));
const missing=expected.filter(k=>!fs.existsSync(path.join(partsDir,k+'.json')));
if(missing.length){console.error('INCOMPLETE',missing.length,missing.slice(0,10));process.exit(2);}
const res={},scoreData={train:[],validation:[],oos:[]},unavailable=[],durations=[];
for(const k of expected){
 const p=JSON.parse(fs.readFileSync(path.join(partsDir,k+'.json'),'utf8'));
 if(p.unavailable){unavailable.push({sym:p.sym,missing:p.unavailable});continue;}
 durations.push(p.duration_ms);
 for(const [key,v] of Object.entries(p.res)){
  res[key]=res[key]||{trades:[],signals:0,bars:0,symbols:new Set()};
  res[key].trades.push(...v.trades);res[key].signals+=v.signals;res[key].bars+=v.bars;res[key].symbols.add(p.sym);
 }
 for(const g of Object.keys(scoreData)) scoreData[g].push(...(p.scoreData[g]||[]));
}
const M=['current','category_balanced','median_direction','momentum_regime','vol_scaled','risk_percentile'];
const summary={};
for(const name of M){summary[name]={};for(const g of ['train','validation','oos']){
 const r=res[`${name}:${g}`]||{trades:[],signals:0,bars:0,symbols:new Set()};
 const tr=r.trades,w=tr.filter(x=>x>0),eq=tr.reduce((a,b)=>a+b,0),gw=w.reduce((a,b)=>a+b,0),gl=tr.filter(x=>x<=0).reduce((a,b)=>a+Math.abs(b),0);
 let run=0,peak=0,dd=0;for(const p of tr){run+=p;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 summary[name][g]={bars:r.bars,symbols:r.symbols.size,signals:r.signals,trades:tr.length,
  win_rate:tr.length?+(w.length/tr.length).toFixed(4):null,expectancy:tr.length?+(eq/tr.length).toFixed(8):null,
  profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8)};}}
const sig=x=>1/(1+Math.exp(-x));let a=0,b=0;const lr=0.01;
for(let e=0;e<300;e++){let ga=0,gb=0;for(const d of scoreData.train){const p=sig(a+b*d.abs),err=(d.y?1:0)-p;ga+=err;gb+=err*d.abs;}
 a+=lr*ga/scoreData.train.length;b+=lr*gb/scoreData.train.length;}
const brierOf=(arr,pred)=>arr.reduce((s,d)=>s+Math.pow(pred(d)-(d.y?1:0),2),0)/arr.length;
const valLog=brierOf(scoreData.validation,d=>sig(a+b*d.abs)),valConst=brierOf(scoreData.validation,()=>0.5);
const chosen=valLog<valConst?'logistic':'constant';const pred=chosen==='logistic'?(d=>sig(a+b*d.abs)):(()=>0.5);
const bins=Array.from({length:10},()=>({n:0,p:0,y:0}));
for(const d of scoreData.oos){const p=pred(d),i=Math.min(9,Math.floor(p*10));bins[i].n++;bins[i].p+=p;bins[i].y+=d.y?1:0;}
const reliability=bins.filter(x=>x.n).map(x=>({n:x.n,pred:+(x.p/x.n).toFixed(4),obs:+(x.y/x.n).toFixed(4)}));
const ece=scoreData.oos.length?reliability.reduce((s,x)=>s+x.n/scoreData.oos.length*Math.abs(x.pred-x.obs),0):null;
const out={generated_at:new Date().toISOString(),protocol_sha:PROTOCOL,split,
 dataset:{months:MONTHS,bars_per_month:60,warmup:140,horizon:12,
  costs:{fee_slippage:0.0006,funding_per_bar:0.0001/3,delisting_shock:0.02},unavailable,
  completed_parts:expected.length,avg_part_ms:Math.round(durations.reduce((a,b)=>a+b,0)/durations.length)},
 samples:{train:scoreData.train.length,validation:scoreData.validation.length,oos:scoreData.oos.length},
 calibration:{chosen_on_validation:chosen,train_logistic:{intercept:+a.toFixed(6),slope:+b.toFixed(6)},
  val_brier_logistic:+valLog.toFixed(6),val_brier_constant:+valConst.toFixed(6),
  oos_brier:+brierOf(scoreData.oos,pred).toFixed(6),oos_brier_baseline:+brierOf(scoreData.oos,()=>0.5).toFixed(6),
  oos_ece:+ece.toFixed(6),reliability_curve:reliability},summary};
const target=path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json');
fs.writeFileSync(target+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(target+'.tmp',target);
console.log(JSON.stringify({parts:expected.length,samples:out.samples,calibration:out.calibration},null,2));
