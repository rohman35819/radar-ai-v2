#!/usr/bin/env node
/** Structural alpha + independent risk worker (past-only, atomic checkpoint). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.STRUCT_DATA_DIR,OUT=process.env.STRUCT_OUT_DIR;
if(!DIR||!OUT)throw new Error('STRUCT_DATA_DIR and STRUCT_OUT_DIR required');
fs.mkdirSync(OUT,{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const W=Number(process.env.STRUCT_WORKER||0),NW=Number(process.env.STRUCT_WORKERS||3);
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const WARM=140,HORIZON=12,FEE_SLIP=0.0006,FUNDING=0.0001/3;
const ALPHA_CATS=new Set(['return_momentum_volatility','mean_reversion_statarb']);
const ALPHA_ROLES=new Set(['SIGNAL','RET']);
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
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const tasks=SYMS.flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
for(const {sym,month} of tasks){
 const part=path.join(OUT,`${sym}:${month}.json`);
 if(fs.existsSync(part)){console.log('SKIP',sym,month);continue;}
 const t0=Date.now();let obj;
 try{
  const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
  const cur=parse(sym,month);if(!cur||cur.length<160)throw new Error('INSUFFICIENT_CANDLES');
  const prior=prev?(parse(sym,prev)||[]).slice(-WARM):[];
  const series=[...prior,...cur],start=prior.length;
  const eng=createDefaultEngine(),alphaDefs=eng.listFormulas().filter(f=>ALPHA_CATS.has(f.category)&&ALPHA_ROLES.has(f.role||'SIGNAL'));
  const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
  const lastBar=new Map();for(let i=start;i<series.length;i++)lastBar.set(dayOf(series[i]),i);
  const decisions=[];
  for(let i=0;i<series.length;i++){
   if(i<start)continue;
   if(lastBar.get(dayOf(series[i]))!==i||i<WARM||i+HORIZON>=series.length)continue;
   const c=series[i],snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:series.slice(0,i+1),
    benchmarkCandles:series.slice(0,i+1),peerCandles:{BTCUSDT:series.slice(0,i+1)},...mk(c),now:c.closeTime});
   const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
   const contrib=alphaDefs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
   const wsum=contrib.reduce((a,f)=>a+Math.abs(f.weight),0);
   const A=wsum>0?Math.tanh(contrib.reduce((a,f)=>a+f.weight*f.normalized,0)/wsum):0;
   const closes=series.slice(i-WARM+1,i+1).map(x=>x.close);
   const rets=[];for(let k=1;k<closes.length;k++)rets.push(Math.log(closes[k]/closes[k-1]));
   const mu=rets.reduce((a,b)=>a+b,0)/rets.length;
   const vol=Math.sqrt(rets.reduce((a,b)=>a+(b-mu)**2,0)/rets.length)*Math.sqrt(24*365);
   let peak=closes[0],dd=0;for(const p of closes){peak=Math.max(peak,p);dd=Math.max(dd,(peak-p)/peak);}
   const spread_bps=(c.high-c.low)/c.close*10000;
   const liq=median(series.slice(Math.max(0,i-20),i).map(x=>x.close*x.volume));
   const factors={vol_safety:clamp(1-(vol-0.2)/0.8,0,1),spread_safety:clamp(1-spread_bps/10,0,1),
    liquidity_safety:clamp(Math.log10(Math.max(liq,1)/250000)/2,0,1),dd_safety:clamp(1-dd/0.15,0,1)};
   const risk_ind=(factors.vol_safety+factors.spread_safety+factors.liquidity_safety+factors.dd_safety)/4;
   const ret=(series[i+HORIZON].close-series[i+1].open)/series[i+1].open;
   decisions.push({as_of:new Date(c.closeTime).toISOString(),symbol:sym,timeframe:'H1',
    alpha:+A.toFixed(8),abs_alpha:+Math.abs(A).toFixed(8),alpha_formula_count:contrib.length,
    risk_engine:+snap.riskFilterStrength.toFixed(6),risk_independent:+risk_ind.toFixed(6),
    factor_values:Object.fromEntries(Object.entries(factors).map(([k,v])=>[k,+v.toFixed(6)])),
    spread_proxy_bps:+spread_bps.toFixed(4),liquidity_proxy_usd:+liq.toFixed(2),
    regime_vol:+vol.toFixed(6),trailing_dd:+dd.toFixed(6),fwd_ret:+ret.toFixed(8),
    hit12:(A>0?1:A<0?-1:0)*ret>0});
  }
  obj={sym,month,duration_ms:Date.now()-t0,alpha_formula_count:alphaDefs.length,
   decisions_evaluated:decisions.length,decisions};
 }catch(e){obj={sym,month,error:String(e.message||e).slice(0,200),decisions_evaluated:0,decisions:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',sym,month,'days',obj.decisions_evaluated,'ms',obj.duration_ms||0,obj.error||'');
}
