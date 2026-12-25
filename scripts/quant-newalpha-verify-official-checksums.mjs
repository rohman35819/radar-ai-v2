#!/usr/bin/env node
/** Verify downloaded official archives against the checksums published by data.binance.vision. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const OUT=process.env.NEWALPHA_DATA_DIR;
if(!OUT)throw new Error('NEWALPHA_DATA_DIR required');
const BASE='https://data.binance.vision/data/futures/um';
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const tasks=SYMS.flatMap(s=>MONTHS.flatMap(month=>{
 const day=`${month}-15`;
 return [{kind:'klines',name:`${s}-1h-${month}`,url:`${BASE}/monthly/klines/${s}/1h/${s}-1h-${month}.zip`},
  {kind:'bookdepth',name:`${s}-bookDepth-${day}`,url:`${BASE}/daily/bookDepth/${s}/${s}-bookDepth-${day}.zip`}];
}));
let ok=0,fail=0;const failures=[];
for(const t of tasks){
 const zip=path.join(OUT,t.kind,t.name+'.zip');
 const local=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
 const r=await fetch(t.url+'.CHECKSUM',{signal:AbortSignal.timeout(20000)});
 if(!r.ok){fail++;failures.push({name:t.name,error:'HTTP_'+r.status});continue;}
 const txt=await r.text();
 const official=txt.trim().split(/\s+/)[0].toLowerCase();
 if(official!==local){fail++;failures.push({name:t.name,official,local});}
 else ok++;
}
console.log(JSON.stringify({total:tasks.length,official_checksum_match:ok,fail,failures:failures.slice(0,10)}));
if(fail)process.exit(1);
