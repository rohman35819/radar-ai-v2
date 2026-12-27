#!/usr/bin/env node
/** Precompute past-only daily trailing-140 annualised volatility from official 1h klines. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const FUT=process.env.RCC_FUT_DIR,OUT=process.env.RCC_OUT_DIR;
if(!FUT||!OUT)throw new Error('RCC_FUT_DIR and RCC_OUT_DIR required');
fs.mkdirSync(path.join(OUT,'vol140'),{recursive:true});
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
for(const sym of SYMS){
 const bars=[];
 for(const m of MONTHS){const p=path.join(FUT,`${sym}-1h-${m}.csv`),z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
  const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
  if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+p);
  bars.push(...fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
   return {close:+q[4],closeTime:+q[6]};}));}
 for(let i=1;i<bars.length;i++)if(bars[i].closeTime!==bars[i-1].closeTime+3600000)throw new Error('GAP:'+sym);
 const rets=bars.map((b,i)=>i>0?Math.log(b.close/bars[i-1].close):0);
 const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
 const lastBar=new Map();for(let i=0;i<bars.length;i++)lastBar.set(dayOf(bars[i]),i);
 const out=[];
 for(const [day,i] of lastBar){if(i<140)continue;
  const r=rets.slice(i-139,i+1),mu=mean(r);
  const v=Math.sqrt(r.reduce((a,b)=>a+(b-mu)**2,0)/r.length)*Math.sqrt(24*365);
  out.push({day,vol140:+v.toFixed(8)});}
 out.sort((a,b)=>a.day.localeCompare(b.day));
 fs.writeFileSync(path.join(OUT,'vol140',`${sym}.json`),JSON.stringify({sym,days:out}));
 console.log('VOLPREP',sym,'days',out.length);
}
