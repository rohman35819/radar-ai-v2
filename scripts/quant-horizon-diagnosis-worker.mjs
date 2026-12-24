#!/usr/bin/env node
/** Horizon + label audit worker (past-only alpha, atomic checkpoint). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.HORIZON_DATA_DIR,OUT=process.env.HORIZON_OUT_DIR;
if(!DIR||!OUT)throw new Error('HORIZON_DATA_DIR and HORIZON_OUT_DIR required');
fs.mkdirSync(OUT,{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const W=Number(process.env.HORIZON_WORKER||0),NW=Number(process.env.HORIZON_WORKERS||3);
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const WARM=140,HORIZONS=[3,6,12,24,48],FEE=0.0006,FUND=0.0001/3;
const ALPHA_CATS=new Set(['return_momentum_volatility','mean_reversion_statarb']),ALPHA_ROLES=new Set(['SIGNAL','RET']);
const parse=(sym,m)=>{
 const p=path.join(DIR,'klines',`${sym}-1h-${m}.csv`),z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
 if(!fs.existsSync(p))return null;
 if(fs.existsSync(s)){const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
  if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+sym+':'+m);}
 return fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
  return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};})
  .filter(c=>c.closeTime<Date.now());
};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const tasks=SYMS.flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
let labelViolations=0;
for(const {sym,month} of tasks){
 const part=path.join(OUT,`${sym}:${month}.json`);
 if(fs.existsSync(part)){console.log('SKIP',sym,month);continue;}
 const t0=Date.now();let obj;
 try{
  const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
  const cur=parse(sym,month);if(!cur||cur.length<160)throw new Error('INSUFFICIENT_CANDLES');
  const prior=prev?(parse(sym,prev)||[]).slice(-WARM):[];
  const series=[...prior,...cur],start=prior.length;
  const eng=createDefaultEngine(),defs=eng.listFormulas().filter(f=>ALPHA_CATS.has(f.category)&&ALPHA_ROLES.has(f.role||'SIGNAL'));
  const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
  const lastBar=new Map();for(let i=start;i<series.length;i++)lastBar.set(dayOf(series[i]),i);
  const decisions=[],checks={alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0};
  for(let i=0;i<series.length;i++){
   if(i<start)continue;
   if(lastBar.get(dayOf(series[i]))!==i||i<WARM||i+48>=series.length)continue;
   const c=series[i];
   // Alignment check: next bar opens exactly at current bar close + 1ms, all bars 1h contiguous
   const align=series[i+1].openTime===c.closeTime+1 && series[i+1].openTime-c.openTime===3600000;
   if(align)checks.alignment_ok++;else checks.alignment_fail++;
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:series.slice(0,i+1),
    benchmarkCandles:series.slice(0,i+1),peerCandles:{BTCUSDT:series.slice(0,i+1)},...mk(c),now:c.closeTime});
   const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
   const contrib=defs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
   const ws=contrib.reduce((a,f)=>a+Math.abs(f.weight),0);
   const A=ws>0?Math.tanh(contrib.reduce((a,f)=>a+f.weight*f.normalized,0)/ws):0;
   // No-leak: warmup window closes strictly before decision bar; target opens strictly after
   const noLeak=(series[i-WARM].closeTime<c.openTime && series[i+1].openTime>c.closeTime);
   if(noLeak)checks.no_leak_ok++;else checks.no_leak_fail++;
   const closes=series.slice(i-WARM+1,i+1).map(x=>x.close),rets=[];
   for(let k=1;k<closes.length;k++)rets.push(Math.log(closes[k]/closes[k-1]));
   const mu=rets.reduce((a,b)=>a+b,0)/rets.length;
   const vol=Math.sqrt(rets.reduce((a,b)=>a+(b-mu)**2,0)/rets.length)*Math.sqrt(24*365);
   const outH={};
   for(const H of HORIZONS){
    const entry=series[i+1].open,target=series[i+H].close;
    const raw=(target-entry)/entry;
    const net=(A>0?1:A<0?-1:0)*raw-FEE-FUND*H;
    outH[H]={raw:+raw.toFixed(8),net:+net.toFixed(8),target_up:raw>0,target_down:raw<0,
      hit:(A>0&&raw>0)||(A<0&&raw<0),gate_pass:Math.abs(A)>=0.65&&snap.riskFilterStrength>=0.60};
   }
   decisions.push({as_of:new Date(c.closeTime).toISOString(),symbol:sym,timeframe:'H1',
    alpha:+A.toFixed(8),risk_engine:+snap.riskFilterStrength.toFixed(6),
    regime_vol:+vol.toFixed(6),regime:vol<0.35?'low_vol':vol>0.65?'high_vol':'mid_vol',
    horizon:outH});
  }
  labelViolations+=checks.alignment_fail+checks.no_leak_fail;
  obj={sym,month,duration_ms:Date.now()-t0,checks,decisions_evaluated:decisions.length,decisions};
 }catch(e){obj={sym,month,error:String(e.message||e).slice(0,200),checks:{alignment_fail:1,no_leak_fail:1},decisions_evaluated:0,decisions:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',sym,month,'days',obj.decisions_evaluated,'ms',obj.duration_ms||0,obj.error||'');
}
