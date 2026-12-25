#!/usr/bin/env node
/** Fetch latest-1000 spot aggTrades strictly before each daily decision-bar close (bounded micro-sample). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const OUT=process.env.NEWALPHA_DATA_DIR;
if(!OUT)throw new Error('NEWALPHA_DATA_DIR required');
fs.mkdirSync(path.join(OUT,'aggtrades'),{recursive:true});
const BASE='https://data-api.binance.vision/api/v3/aggTrades';
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const FUT=process.env.HORIZON_DATA_DIR;
if(!FUT)throw new Error('HORIZON_DATA_DIR required');
// Decision bars: last closed H1 bar of each UTC day from 2025-01-01..2026-11-30.
const decisionTimes=new Map();
for(const sym of SYMS){
 const days=new Map();
 for(const y of [2025,2026])for(let m=1;m<=12;m++){
  if(y===2026&&m>11)continue;
  const p=path.join(FUT,'klines',`${sym}-1h-${y}-${String(m).padStart(2,'0')}.csv`);
  for(const line of fs.readFileSync(p,'utf8').trim().split('\n').slice(1)){
   const q=line.split(','),ct=+q[6],day=new Date(ct).toISOString().slice(0,10);
   if(day<'2025-01-01')continue;
   if(!days.has(day)||ct>days.get(day))days.set(day,ct);
  }
 }
 decisionTimes.set(sym,[...days.entries()].sort());
}
const tasks=SYMS.flatMap(sym=>decisionTimes.get(sym).map(([day,ct])=>({sym,day,end:ct})));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let done=0,errors=0;const queue=[...tasks];
async function worker(){
 while(queue.length){
  const t=queue.shift(),p=path.join(OUT,'aggtrades',`${t.sym}:${t.day}.json`);
  if(fs.existsSync(p)){done++;continue;}
  for(let a=0;a<5;a++){
   try{
    const url=`${BASE}?symbol=${t.sym}&endTime=${t.end}&limit=1000`;
    const r=await fetch(url,{signal:AbortSignal.timeout(20000)});
    if(!r.ok)throw new Error('HTTP_'+r.status);
    const txt=await r.text(),trades=JSON.parse(txt);
    if(!Array.isArray(trades)||trades.length<100)throw new Error('SHORT:'+trades.length);
    for(const x of trades)if(x.T>t.end)throw new Error('FUTURE_TRADE:'+x.T);
    const sha=crypto.createHash('sha256').update(txt).digest('hex');
    fs.writeFileSync(p+'.tmp',JSON.stringify({symbol:t.sym,day:t.day,end:t.end,source:BASE,sha256:sha,trades,fetched_at:new Date().toISOString()}));
    fs.renameSync(p+'.tmp',p);done++;break;
   }catch(e){if(a===4){errors++;console.log('FAIL',t.sym,t.day,String(e.message||e).slice(0,100));}else await sleep(1200*(a+1));}
  }
 }
}
await Promise.all(Array.from({length:3},worker));
console.log(JSON.stringify({total:tasks.length,done,errors}));
