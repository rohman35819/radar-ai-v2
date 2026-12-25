#!/usr/bin/env node
/** Fetch public spot 1h klines (data-api.binance.vision) in <=500-bar windows, atomic checkpoint + SHA256. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const OUT=process.env.NEWALPHA_DATA_DIR;
if(!OUT)throw new Error('NEWALPHA_DATA_DIR required');
fs.mkdirSync(path.join(OUT,'spot'),{recursive:true});
const BASE='https://data-api.binance.vision/api/v3/klines';
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const tasks=SYMS.flatMap(s=>MONTHS.flatMap(m=>{
 const [y,mo]=m.split('-').map(Number),a=Date.UTC(y,mo-1,1),b=Date.UTC(y,mo,1),mid=a+15*86400000;
 return [{sym:s,month:m,half:0,start:a,end:mid-1},{sym:s,month:m,half:1,start:mid,end:b-1}];
}));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function fetchOne(t){
 const url=`${BASE}?symbol=${t.sym}&interval=1h&startTime=${t.start}&endTime=${t.end}&limit=500`;
 const r=await fetch(url,{signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw new Error('HTTP_'+r.status);
 const arr=JSON.parse(await r.text());
 if(!Array.isArray(arr)||arr.length<100)throw new Error('SHORT_WINDOW:'+arr.length);
 for(const k of arr)if(k[0]%3600000!==0||k[6]!==k[0]+3599999||k[6]>=Date.now())throw new Error('BAD_TIMESTAMP:'+k[0]);
 return arr;
}
let done=0,errors=0;const queue=[...tasks];
async function worker(){
 while(queue.length){
  const t=queue.shift(),p=path.join(OUT,'spot',`${t.sym}-1h-${t.month}-h${t.half}.json`);
  if(fs.existsSync(p)){done++;continue;}
  for(let a=0;a<3;a++){
   try{const bars=await fetchOne(t);
    fs.writeFileSync(p+'.tmp',JSON.stringify({symbol:t.sym,month:t.month,half:t.half,source:BASE,start:t.start,end:t.end,bars,fetched_at:new Date().toISOString()}));
    fs.renameSync(p+'.tmp',p);done++;break;
   }catch(e){if(a===2){errors++;console.log('FAIL',t.sym,t.month,t.half,String(e.message||e).slice(0,120));}else await sleep(500*(a+1));}
  }
 }
}
await Promise.all(Array.from({length:4},worker));
// Merge halves into monthly canonical files with SHA256 over sorted raw kline rows.
for(const sym of SYMS)for(const m of MONTHS){
 const parts=[0,1].map(h=>JSON.parse(fs.readFileSync(path.join(OUT,'spot',`${sym}-1h-${m}-h${h}.json`),'utf8')).bars);
 const bars=parts.flat().sort((x,y)=>x[0]-y[0]);
 const seen=new Set();for(const k of bars){if(seen.has(k[0]))throw new Error('DUP:'+sym+':'+m);seen.add(k[0]);}
 const txt=JSON.stringify(bars);
 fs.writeFileSync(path.join(OUT,'spot',`${sym}-1h-${m}.json.tmp`),
  JSON.stringify({symbol:sym,month:m,source:BASE,sha256:crypto.createHash('sha256').update(txt).digest('hex'),bars,fetched_at:new Date().toISOString()}));
 fs.renameSync(path.join(OUT,'spot',`${sym}-1h-${m}.json.tmp`),path.join(OUT,'spot',`${sym}-1h-${m}.json`));
}
console.log(JSON.stringify({windows:tasks.length,months:MONTHS.length*SYMS.length,done,errors}));
