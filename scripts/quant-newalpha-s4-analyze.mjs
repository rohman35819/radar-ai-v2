#!/usr/bin/env node
/** Aggregate S4 declared-registry trade-formula probe (validation-only selection, single OOS report). */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.NEWALPHA_OUT_DIR;
if(!OUT)throw new Error('NEWALPHA_OUT_DIR required');
const auc=(ys,ss)=>{const pairs=ys.map((y,i)=>({y,s:ss[i]})).sort((a,b)=>a.s-b.s);
 const pos=pairs.filter(p=>p.y===1).length,neg=pairs.length-pos;if(!pos||!neg)return null;
 let rp=0,i=0;while(i<pairs.length){let j=i;while(j<pairs.length&&pairs[j].s===pairs[i].s)j++;
  const avg=(i+1+j)/2;for(let k=i;k<j;k++)if(pairs[k].y===1)rp+=avg;i=j;}
 return +((rp-pos*(pos+1)/2)/(pos*neg)).toFixed(6);};
const pearson=(a,b)=>{const n=Math.min(a.length,b.length);if(n<10)return null;
 const x=a.slice(0,n),y=b.slice(0,n),mx=x.reduce((s,v)=>s+v,0)/n,my=y.reduce((s,v)=>s+v,0)/n;
 const num=x.reduce((s,v,i)=>s+(v-mx)*(y[i]-my),0),dx=Math.sqrt(x.reduce((s,v)=>s+(v-mx)**2,0)),dy=Math.sqrt(y.reduce((s,v)=>s+(v-my)**2,0));
 return dx>1e-12&&dy>1e-12?+(num/(dx*dy)).toFixed(4):null;};
const base=fs.readdirSync(path.join(OUT,'parts')).filter(f=>f.endsWith('.json'))
 .flatMap(f=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',f),'utf8')).decisions);
const byKey=new Map(base.map(r=>[`${r.symbol}|${r.as_of.slice(0,10)}`,r]));
const s4=fs.readdirSync(path.join(OUT,'s4parts')).filter(f=>f.endsWith('.json'))
 .flatMap(f=>JSON.parse(fs.readFileSync(path.join(OUT,'s4parts',f),'utf8')).rows);
const split=d=>d<'2025-07-01'?'train':d<'2026-01-01'?'validation':d<'2026-07-01'?'oos':'holdout';
const ids=[...new Set(s4.flatMap(r=>Object.keys(r.values)))].sort();
const out={generated_at:new Date().toISOString(),samples:s4.length,formulas:{},baseline:{}};
const joined=s4.map(r=>({...r,base:byKey.get(`${r.symbol}|${r.day}`)})).filter(r=>r.base);
for(const s of ['train','validation','oos','holdout']){
 const rs=joined.filter(r=>split(r.day)===s);
 out.baseline[s]={n:rs.length,auc:auc(rs.map(r=>r.target_up?1:0),rs.map(r=>r.base.alpha0))};
}
for(const id of ids){
 const rec={};
 // Orientation is fixed on TRAIN only; validation/OOS/holdout are never used to choose sign.
 const tr=joined.filter(r=>split(r.day)==='train'&&r.values[id]!==null);
 const sign=pearson(tr.map(r=>r.values[id]),tr.map(r=>r.target_up?1:0))>=0?1:-1;
 rec.train_sign=sign;
 for(const s of ['train','validation','oos','holdout']){
  const rs=joined.filter(r=>split(r.day)===s&&r.values[id]!==null);
  const ys=rs.map(r=>r.target_up?1:0),vs=rs.map(r=>r.values[id]);
  rec[s]={n:rs.length,non_null:rs.length,auc:auc(ys,vs.map(v=>sign*v)),corr_with_alpha0:pearson(vs,rs.map(r=>r.base.alpha0))};
 }
 out.formulas[id]=rec;
}
const t=path.join(ROOT,'docs/quant/quant-newalpha-s4-evidence-20261225.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({samples:out.samples,baseline:out.baseline,formulas:Object.keys(out.formulas)},null,2));
