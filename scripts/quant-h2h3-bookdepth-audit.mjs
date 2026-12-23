#!/usr/bin/env node
/** Stratified point-in-time bookDepth audit (15th day each month). */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.H2H3_DATA_DIR;
const partsDir=path.join(DIR,'parts');
const rows=[];
for(const f of fs.readdirSync(partsDir).filter(x=>x.endsWith('.json'))){
 const p=JSON.parse(fs.readFileSync(path.join(partsDir,f),'utf8'));
 for(const d of p.decisions){
  const day=d.as_of.slice(0,10);if(day.slice(8,10)!=='15'||d.as_of.slice(11,13)!=='23')continue;
  const csv=path.join(DIR,'bookdepth',`${p.sym}-bookDepth-${day}.csv`);
  if(!fs.existsSync(csv)){rows.push({sym:p.sym,day,status:'DATA_UNAVAILABLE'});continue;}
  const lines=fs.readFileSync(csv,'utf8').trim().split('\n').slice(1);
  const stamp=d.as_of.slice(0,16).replace('T',' ');
  const nearby=lines.filter(l=>{const ts=l.split(',')[0];return ts<=stamp;}).slice(-10);
  const target=nearby.length?nearby[nearby.length-1].split(',')[0]:null;
  const snap=lines.filter(l=>l.startsWith(target+',')&&Math.abs(+l.split(',')[1])<=1)
   .reduce((a,l)=>a+(+l.split(',')[3]),0);
  rows.push({sym:p.sym,day,as_of:d.as_of,book_notional_pm1_pct:+snap.toFixed(2),
   liquidity_proxy_usd:d.liquidity_proxy_usd,
   liquidity_above_median:snap>=80000000,proxy_above_median:d.liquidity_proxy_usd>=80000000});
 }
}
const matched=rows.filter(r=>r.book_notional_pm1_pct!==undefined);
const agree=matched.filter(r=>r.liquidity_above_median===r.proxy_above_median).length;
const out={stratified_days:rows.length,matched:matched.length,threshold_usd_pm1_pct:80000000,
 directional_agreement:matched.length?+(agree/matched.length).toFixed(4):null,
 unavailable:rows.filter(r=>r.status==='DATA_UNAVAILABLE').length,samples:rows.slice(0,20)};
fs.writeFileSync(path.join(DIR,'bookdepth-audit.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify(out,null,2));
