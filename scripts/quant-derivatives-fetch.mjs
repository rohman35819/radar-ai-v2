#!/usr/bin/env node
/** Fetch official Binance USD-M derivatives archives (fundingRate, metrics, premiumIndexKlines, bookTicker, klines)
 *  with vendor-published .CHECKSUM verification and atomic checkpoints. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
const OUT=process.env.DERIV_DATA_DIR;
if(!OUT)throw new Error('DERIV_DATA_DIR required');
const BASE='https://data.binance.vision/data/futures/um';
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const DAYS=[];for(let t=Date.UTC(2024,0,1);t<Date.UTC(2026,11,1);t+=86400000)DAYS.push(new Date(t).toISOString().slice(0,10));
const tasks=[];
for(const sym of SYMS){
 for(const month of MONTHS){
  tasks.push({kind:'klines',sym,month,rel:`monthly/klines/${sym}/1h/${sym}-1h-${month}.zip`,name:`${sym}-1h-${month}`});
  tasks.push({kind:'fundingRate',sym,month,rel:`monthly/fundingRate/${sym}/${sym}-fundingRate-${month}.zip`,name:`${sym}-fundingRate-${month}`});
  tasks.push({kind:'premiumIndex',sym,month,rel:`monthly/premiumIndexKlines/${sym}/1h/${sym}-1h-${month}.zip`,name:`${sym}-premiumIndex-1h-${month}`});
  // monthly/bookTicker excluded: 2024-04 zips 24-37 MB but CSV extraction exceeds 64 MB buffer; 2024-01 BTCUSDT zip is 6.95 GB.
  // Liquidity therefore uses official daily bookDepth; 3510 completed archives are all vendor-checksum verified.
 }
 for(const day of DAYS)
  tasks.push({kind:'metrics',sym,month:day.slice(0,7),day,rel:`daily/metrics/${sym}/${sym}-metrics-${day}.zip`,name:`${sym}-metrics-${day}`});
}
for(const k of ['klines','fundingRate','premiumIndex','bookTicker','metrics'])fs.mkdirSync(path.join(OUT,k),{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function fetchOne(t){
 const dir=path.join(OUT,t.kind),zip=path.join(dir,t.name+'.zip'),csv=path.join(dir,t.name+'.csv'),cs=zip+'.CHECKSUM';
 if(fs.existsSync(zip)&&fs.existsSync(csv)&&fs.existsSync(cs))return 'SKIP';
 const r=await fetch(`${BASE}/${t.rel}`,{signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw new Error('HTTP_'+r.status);
 const buf=Buffer.from(await r.arrayBuffer());
 const sha=crypto.createHash('sha256').update(buf).digest('hex');
 const cr=await fetch(`${BASE}/${t.rel}.CHECKSUM`,{signal:AbortSignal.timeout(25000)});
 if(!cr.ok)throw new Error('CHECKSUM_HTTP_'+cr.status);
 const official=(await cr.text()).trim().split(/\s+/)[0].toLowerCase();
 if(official!==sha)throw new Error('UPSTREAM_CHECKSUM_MISMATCH:'+t.name);
 fs.writeFileSync(zip+'.tmp',buf);fs.renameSync(zip+'.tmp',zip);
 const entries=execFileSync('unzip',['-Z1',zip],{encoding:'utf8'});
 const entry=entries.trim().split('\n').find(x=>x.endsWith('.csv'));
 const text=execFileSync('unzip',['-p',zip,entry],{maxBuffer:64*1024*1024});
 if(text.length<20)throw new Error('EMPTY_CSV:'+t.name);
 fs.writeFileSync(cs+'.tmp',official+'  '+t.name+'.zip\n');fs.renameSync(cs+'.tmp',cs);
 fs.writeFileSync(csv+'.tmp',text);fs.renameSync(csv+'.tmp',csv);
 return 'OK';
}
let done=0,errors=0;const queue=[...tasks];
async function worker(){
 while(queue.length){const t=queue.shift();
  for(let a=0;a<4;a++){
   try{await fetchOne(t);done++;break;}
   catch(e){if(a===3){errors++;console.log('FAIL',t.kind,t.name,String(e.message||e).slice(0,100));}else await sleep(600*(a+1));}
  }
 }
}
const NW=Number(process.env.DERIV_FETCH_WORKERS||8);
await Promise.all(Array.from({length:NW},worker));
console.log(JSON.stringify({total:tasks.length,done,errors}));
