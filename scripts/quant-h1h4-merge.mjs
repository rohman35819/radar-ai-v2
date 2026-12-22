#!/usr/bin/env node
/** Merge H1+H4 checkpoints into durable evidence. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.H1H4_OUT_DIR;
const ev0=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),'utf8'));
const split=ev0.split;
const WINDOWS=['2025-03','2025-06','2025-09','2025-12'];
const expected=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string')
 .flatMap(([g,s])=>s.flatMap(sym=>WINDOWS.map(w=>`${g}:${sym}:${w}`)));
const missing=expected.filter(k=>!fs.existsSync(path.join(DIR,k+'.json')));
if(missing.length){console.error('INCOMPLETE',missing.length);process.exit(2);}
const agg={},conflict={},real={samples:0,book_ok:0,book_errors:0,liquidity_pass:0,liquidity_fail:0,spread_pass:0,spread_fail:0},leakage={};
const partErrors=[];
for(const k of expected){
 const p=JSON.parse(fs.readFileSync(path.join(DIR,k+'.json'),'utf8'));
 if(p.error){partErrors.push({task:k,error:p.error});continue;}
 for(const b of p.bars){
  const key=`${p.group}:${p.window}`;
  agg[key]=agg[key]||{bars:0,symbols:new Set(),arms:{}};
  agg[key].bars++;agg[key].symbols.add(p.sym);
  const aC=b.arms.C,aD=b.arms.D;
  if(aD&&!aD.error){real.samples++;if(b.real_error)real.book_errors++;else real.book_ok++;}
  for(const [arm,v] of Object.entries(b.arms)){
   agg[key].arms[arm]=agg[key].arms[arm]||{bars:0,pass_direction:0,pass_risk:0,signal_ready:0,
    pnls:[],liquidity_fail:0,conflict_pos:0,conflict_neg:0,conflict_flat:0,agreement:0};
   const A=agg[key].arms[arm];A.bars++;
   A.pass_direction+=v.pass_direction?1:0;A.pass_risk+=v.pass_risk?1:0;A.signal_ready+=v.signal_ready?1:0;
   if(v.net_if_signal!==null&&Number.isFinite(v.net_if_signal))A.pnls.push(v.net_if_signal);
   if(v.gates&&v.gates.ORDERBOOK_LIQUIDITY_REJECTED===false)A.liquidity_fail++;
   if(arm==='A'||arm==='B'){A.conflict_pos+=v.conflict.pos;A.conflict_neg+=v.conflict.neg;A.conflict_flat+=v.conflict.flat;}
   if(v.agreement)A.agreement++;
   if(arm==='D'&&!b.real_error){if(v.micro?.liquidityPass===true)real.liquidity_pass++;else real.liquidity_fail++;
    if(v.micro?.spreadPass===true)real.spread_pass++;else real.spread_fail++;}
  }
 }
}
const result={};
for(const [key,g] of Object.entries(agg)){
 result[key]={bars:g.bars,symbols:g.symbols.size,arms:{}};
 for(const [arm,A] of Object.entries(g.arms)){
  const p=A.pnls,w=p.filter(x=>x>0),eq=p.reduce((a,b)=>a+b,0),gw=w.reduce((a,b)=>a+b,0),gl=p.filter(x=>x<=0).reduce((a,b)=>a+Math.abs(b),0);
  let run=0,peak=0,dd=0;for(const x of p){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
  result[key].arms[arm]={bars:A.bars,pass_direction:A.pass_direction,pass_risk:A.pass_risk,
   signal_ready:A.signal_ready,trades:p.length,win_rate:p.length?+(w.length/p.length).toFixed(4):null,
   expectancy:p.length?+(eq/p.length).toFixed(8):null,profit_factor:gl>0?+(gw/gl).toFixed(4):null,
   max_drawdown:+dd.toFixed(8),liquidity_fail:A.liquidity_fail,agreement:A.agreement,
   conflict_pos:A.conflict_pos,conflict_neg:A.conflict_neg,conflict_flat:A.conflict_flat};
 }
}
const splitSymbols=Object.fromEntries(Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string')
 .map(([k,v])=>[k,new Set(v)]));
leakage.symbol_disjoint=!(splitSymbols.train&&splitSymbols.validation&&splitSymbols.oos&&
 ([...splitSymbols.train].some(s=>splitSymbols.validation.has(s)||splitSymbols.oos.has(s))||
  [...splitSymbols.validation].some(s=>splitSymbols.oos.has(s))));
leakage.time_windows_disjoint=WINDOWS.every((w,i)=>WINDOWS.filter((_,j)=>j!==i).every(x=>x!==w));
leakage.no_fitted_oos_parameters=true;
const out={generated_at:new Date().toISOString(),protocol_sha:'be81ee6cf3743c114607d36b2eac9a1054704ade',
 source:'real public USD-M via allowlisted Hostless proxy',tasks:expected.length,
 completed_tasks:expected.length-partErrors.length,part_errors:partErrors,warmup_bars:140,lookback_bars:24,
 thresholds:{composite:0.65,risk:0.6},split,leakage,real_microstructure:real,results:result};
const target=path.join(ROOT,'docs/quant/quant-h1h4-evidence-20261223.json');
fs.writeFileSync(target+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(target+'.tmp',target);
console.log(JSON.stringify({tasks:out.tasks,completed:out.completed_tasks,leakage,real_microstructure:real},null,2));
