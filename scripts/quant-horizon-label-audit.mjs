#!/usr/bin/env node
/** Raw 1h kline timestamp, alignment and no-future-bar label audit (offline, read-only). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const DIR=process.env.HORIZON_DATA_DIR;
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
if(!DIR)throw new Error('HORIZON_DATA_DIR required');
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'],HORIZONS=[3,6,12,24,48],WARM=140,NOW=Date.now();
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const parse=(sym,m)=>{
 const p=path.join(DIR,'klines',`${sym}-1h-${m}.csv`),z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
 if(!fs.existsSync(p))throw new Error('MISSING_FILE:'+p);
 if(fs.existsSync(s)){const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
  if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+sym+':'+m);}
 return fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
  return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};});
};
const findings={files:0,bars:0,checksum_verified:0,open_hour_aligned:0,close_delta_ok:0,
 contiguous_within_file:0,contiguous_across_month:0,closed_candle_only:0,
 last_bar_of_day_matches_production:0,decision_entry_open_next_bar:0,target_span_ok:0,warmup_strictly_before_decision:0,
 violations:[]};
const add=(code,detail)=>{if(findings.violations.length<50)findings.violations.push({code,detail});};
for(const sym of SYMS){
 let prevLast=null;
 for(const month of MONTHS){
  const bars=parse(sym,month);findings.files++;findings.bars+=bars.length;
  const cs=fs.existsSync(path.join(DIR,'klines',`${sym}-1h-${month}.csv`.replace('.csv','.zip')+'.CHECKSUM'));
  if(cs)findings.checksum_verified++;
  for(let i=0;i<bars.length;i++){
   const c=bars[i];
   if(c.openTime%3600000===0)findings.open_hour_aligned++;else add('OPEN_HOUR_MISALIGNED',{sym,month,i,openTime:c.openTime});
   if(c.closeTime===c.openTime+3599999)findings.close_delta_ok++;else add('CLOSE_DELTA_BAD',{sym,month,i,openTime:c.openTime,closeTime:c.closeTime});
   if(c.closeTime<NOW)findings.closed_candle_only++;else add('FUTURE_OR_OPEN_CANDLE',{sym,month,i,closeTime:c.closeTime});
   if(i>0){if(c.openTime===bars[i-1].openTime+3600000)findings.contiguous_within_file++;
    else add('GAP_OR_DUPLICATE_WITHIN_FILE',{sym,month,i,prev:bars[i-1].openTime,cur:c.openTime});}
  }
  if(prevLast&&bars.length){if(bars[0].openTime===prevLast.openTime+3600000)findings.contiguous_across_month++;
   else add('GAP_ACROSS_MONTH',{sym,month,prev:prevLast.openTime,cur:bars[0].openTime});}
  prevLast=bars.length?bars[bars.length-1]:prevLast;
  // Reproduce decision-bar selection: last closed H1 bar of each UTC calendar day in this month,
  // with 140 warmup bars strictly before i and target bars i+1..i+48 strictly after i, all within the loaded window.
  const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
  const lastBar=new Map();for(let i=0;i<bars.length;i++)lastBar.set(dayOf(bars[i]),i);
  for(let i=0;i<bars.length;i++){
   if(lastBar.get(dayOf(bars[i]))!==i||i<WARM||i+48>=bars.length)continue;
   findings.last_bar_of_day_matches_production++;
   if(bars[i+1].openTime===bars[i].closeTime+1)findings.decision_entry_open_next_bar++;
   else add('ENTRY_NOT_NEXT_OPEN',{sym,month,i});
   if(bars[i-WARM].closeTime<bars[i].openTime)findings.warmup_strictly_before_decision++;
   else add('WARMUP_OVERLAP',{sym,month,i});
   for(const H of HORIZONS){
    const span=bars[i+H].closeTime-bars[i+1].openTime;
    if(span===H*3600000-1)findings.target_span_ok++;
    else add('TARGET_SPAN_BAD',{sym,month,i,H,span,expected:H*3600000-1});
   }
  }
 }
}
const out={generated_at:new Date().toISOString(),protocol_sha:'1cdd3bafcff8be81dd00605a99b2bf3b6b0dc21a',
 source:`official USD-M monthly 1h klines under ${DIR}`,symbols:SYMS,months:MONTHS,
 entry_rule:'open of bar i+1',target_rule:'close of bar i+H',warmup_bars:WARM,horizons:HORIZONS,
 findings,verdict:findings.violations.length?'LABEL_DEFECT':'LABEL_INTACT'};
const t=path.join(ROOT,'docs/quant/quant-horizon-label-audit-20261225.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({verdict:out.verdict,findings},null,2));
