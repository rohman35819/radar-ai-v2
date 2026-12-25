#!/usr/bin/env node
/** Fetch official data.binance.vision USD-M monthly 1h klines + stratified daily bookDepth, checksum + CSV. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
const OUT=process.env.NEWALPHA_DATA_DIR;
if(!OUT)throw new Error('NEWALPHA_DATA_DIR required');
const BASE='https://data.binance.vision/data/futures/um';
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const klineTasks=SYMS.flatMap(s=>MONTHS.map(month=>({kind:'klines',sym:s,month,day:null})));
const bookTasks=SYMS.flatMap(s=>MONTHS.map(month=>({kind:'bookdepth',sym:s,month,day:`${month}-15`})));
const tasks=[...klineTasks,...bookTasks];
fs.mkdirSync(path.join(OUT,'klines'),{recursive:true});
fs.mkdirSync(path.join(OUT,'bookdepth'),{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const urlOf=t=>t.kind==='klines'
 ?`${BASE}/monthly/klines/${t.sym}/1h/${t.sym}-1h-${t.month}.zip`
 :`${BASE}/daily/bookDepth/${t.sym}/${t.sym}-bookDepth-${t.day}.zip`;
const nameOf=t=>t.kind==='klines'?`${t.sym}-1h-${t.month}`:`${t.sym}-bookDepth-${t.day}`;
async function fetchOne(t){
 const url=urlOf(t),name=nameOf(t),dir=path.join(OUT,t.kind),zip=path.join(dir,name+'.zip'),csv=path.join(dir,name+'.csv');
 if(fs.existsSync(zip)&&fs.existsSync(csv)&&fs.existsSync(zip+'.CHECKSUM'))return 'SKIP';
 const r=await fetch(url,{signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw new Error('HTTP_'+r.status);
 const buf=Buffer.from(await r.arrayBuffer());
 const sha=crypto.createHash('sha256').update(buf).digest('hex');
 fs.writeFileSync(zip+'.tmp',buf);fs.renameSync(zip+'.tmp',zip);
 fs.writeFileSync(zip+'.CHECKSUM.tmp',sha+'  '+name+'.zip\n');fs.renameSync(zip+'.CHECKSUM.tmp',zip+'.CHECKSUM');
 const entries=execFileSync('unzip',['-Z1',zip],{encoding:'utf8'}).trim().split('\n');
 const entry=entries.find(e=>e.endsWith('.csv'));if(!entry)throw new Error('NO_CSV:'+name);
 const text=execFileSync('unzip',['-p',zip,entry],{maxBuffer:64*1024*1024});
 if(text.length<1000)throw new Error('SMALL_CSV:'+name);
 fs.writeFileSync(csv+'.tmp',text);fs.renameSync(csv+'.tmp',csv);
 return 'OK';
}
let done=0,errors=0;const queue=[...tasks];
async function worker(){
 while(queue.length){const t=queue.shift();
  for(let a=0;a<3;a++){
   try{await fetchOne(t);done++;break;}
   catch(e){if(a===2){errors++;console.log('FAIL',t.kind,nameOf(t),String(e.message||e).slice(0,100));}else await sleep(400*(a+1));}
  }
 }
}
await Promise.all(Array.from({length:6},worker));
console.log(JSON.stringify({total:tasks.length,done,errors}));
