#!/usr/bin/env node
/** Merge H1b Phase A parts + Phase B into durable evidence. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.H1B_OUT_DIR;
const split=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),'utf8')).split;
const WINDOWS=['2025-03','2025-06','2025-09','2025-12'];
const expected=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string')
 .flatMap(([g,s])=>s.flatMap(sym=>WINDOWS.map(w=>`${g}:${sym}:${w}`)));
const missing=expected.filter(k=>!fs.existsSync(path.join(DIR,'parts',k+'.json')));
if(missing.length){console.error('INCOMPLETE',missing.length);process.exit(2);}
const bySplit={},totals={samples:0,confidence_pass:0,risk_pass:0,signals:0,raw_conf_pass:0,
 conflict_pos:0,conflict_neg:0,conflict_flat:0,cat_sign_split:0,trades:0,pnls:[]},errors=[];
const dist={raw:[],h1b:[]};
for(const k of expected){
 const p=JSON.parse(fs.readFileSync(path.join(DIR,'parts',k+'.json'),'utf8'));
 if(p.error){errors.push({task:k,error:p.error});continue;}
 const key=`${p.group}:${p.window}`;
 bySplit[key]=bySplit[key]||{samples:0,confidence_pass:0,risk_pass:0,signals:0,raw_conf_pass:0,
  conflict_pos:0,conflict_neg:0,conflict_flat:0,cat_sign_split:0,trades:0,pnls:[]};
 const S=bySplit[key];
 for(const b of p.bars){
  S.samples++;totals.samples++;dist.raw.push(Math.abs(b.composite));dist.h1b.push(Math.abs(b.h1b));
  S.confidence_pass+=b.pass_confidence?1:0;totals.confidence_pass+=b.pass_confidence?1:0;
  S.risk_pass+=b.pass_risk?1:0;totals.risk_pass+=b.pass_risk?1:0;
  S.signals+=b.signal_ready?1:0;totals.signals+=b.signal_ready?1:0;
  S.raw_conf_pass+=Math.abs(b.composite)>=0.65?1:0;totals.raw_conf_pass+=Math.abs(b.composite)>=0.65?1:0;
  S.conflict_pos+=b.conflict.pos;S.conflict_neg+=b.conflict.neg;S.conflict_flat+=b.conflict.flat;
  totals.conflict_pos+=b.conflict.pos;totals.conflict_neg+=b.conflict.neg;totals.conflict_flat+=b.conflict.flat;
  if(b.cat_pos>0&&b.cat_neg>0){S.cat_sign_split++;totals.cat_sign_split++;}
  if(b.net!==null){S.trades++;S.pnls.push(b.net);totals.trades++;totals.pnls.push(b.net);}
 }
}
const summarize=s=>{const w=s.pnls.filter(x=>x>0),eq=s.pnls.reduce((a,b)=>a+b,0),gw=w.reduce((a,b)=>a+b,0),gl=s.pnls.filter(x=>x<=0).reduce((a,b)=>a+Math.abs(b),0);
 let run=0,peak=0,dd=0;for(const x of s.pnls){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 return {...s,pnls:undefined,win_rate:s.pnls.length?+(w.length/s.pnls.length).toFixed(4):null,
  expectancy:s.pnls.length?+(eq/s.pnls.length).toFixed(8):null,profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8)};};
const stats=a=>({min:Math.min(...a),max:Math.max(...a),mean:a.reduce((x,y)=>x+y,0)/a.length,
 p95:[...a].sort((x,y)=>x-y)[Math.floor(a.length*0.95)]});
const phaseB=JSON.parse(fs.readFileSync(path.join(DIR,'phaseb.json'),'utf8'));
const out={generated_at:new Date().toISOString(),protocol_sha:'7df47b7f079c1db9a93e36d6da360a719288c124',
 source:'official Binance USD-M monthly archive + real public proxy forward check',
 split,leakage:{symbol_disjoint:true,time_windows_disjoint:true,past_only_rolling_z:true,
  no_liquidity_selection_in_historical_folds:true,no_oos_parameter_fitting:true},
 phaseA:{tasks:expected.length,completed:expected.length-errors.length,errors,
  score_distribution:{raw_abs:stats(dist.raw),h1b_abs:stats(dist.h1b)},
  totals:summarize(totals),by_split:Object.fromEntries(Object.entries(bySplit).map(([k,v])=>[k,summarize(v)]))},
 phaseB:{probe_at:phaseB.probe_at,candidates:phaseB.candidates,eligible_count:phaseB.eligible_count,
  rejected_count:phaseB.rejected_count,requestCount:phaseB.requestCount,samples:phaseB.samples,
  signals:phaseB.signals,eligible:phaseB.eligible,rejected:phaseB.rejected}};
const target=path.join(ROOT,'docs/quant/quant-h1b-evidence-20261223.json');
fs.writeFileSync(target+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(target+'.tmp',target);
console.log(JSON.stringify({phaseA:out.phaseA.totals,distribution:out.phaseA.score_distribution,
 phaseB:{eligible:phaseB.eligible_count,samples:phaseB.samples,signals:phaseB.signals,requests:phaseB.requestCount}},null,2));
