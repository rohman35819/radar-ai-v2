#!/usr/bin/env node
/** Pre-registered descriptive H4 timeframe check (exact 4x1h resampling, last 6 months). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const DIR=process.env.HORIZON_DATA_DIR;
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
if(!DIR)throw new Error('HORIZON_DATA_DIR required');
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'],MONTHS=['2026-03','2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'];
const FROM='2026-06-01',W=140,FEE=0.0006,FUND=0.0001/3*12;
const ALPHA_CATS=new Set(['return_momentum_volatility','mean_reversion_statarb']),ALPHA_ROLES=new Set(['SIGNAL','RET']);
const parse=(sym,m)=>{
 const p=path.join(DIR,'klines',`${sym}-1h-${m}.csv`),z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
 const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
 if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+sym+':'+m);
 return fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
  return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};});
};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const res={generated_at:new Date().toISOString(),protocol_sha:'1cdd3bafcff8be81dd00605a99b2bf3b6b0dc21a',
 note:'Descriptive only; H4 aggregated exactly from 4 contiguous checksum-verified 1h bars; M30 unavailable from 1h archive.',
 timeframe:'H4',horizon_bars:12,warmup_bars:W,symbols:{},checksums:0,violations:0};
for(const sym of SYMS){
 const h1=MONTHS.flatMap(m=>parse(sym,m));
 for(let i=1;i<h1.length;i++)if(h1[i].openTime!==h1[i-1].openTime+3600000)res.violations++;
 const h4=[];
 for(let i=0;i+3<h1.length;i+=4){const g=h1.slice(i,i+4);
  if(g[3].openTime!==g[0].openTime+3*3600000)throw new Error('H4_GAP:'+sym+':'+i);
  h4.push({openTime:g[0].openTime,open:g[0].open,high:Math.max(...g.map(x=>x.high)),
   low:Math.min(...g.map(x=>x.low)),close:g[3].close,volume:g.reduce((s,x)=>s+x.volume,0),
   closeTime:g[3].closeTime});}
 res.checksums+=MONTHS.length;
 const eng=createDefaultEngine(),defs=eng.listFormulas().filter(f=>ALPHA_CATS.has(f.category)&&ALPHA_ROLES.has(f.role||'SIGNAL'));
 const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
 const lastBar=new Map();for(let i=0;i<h4.length;i++)if(h4[i].closeTime>=Date.parse(FROM+'T00:00:00Z')){
  if(!lastBar.has(dayOf(h4[i]))||i>lastBar.get(dayOf(h4[i])))lastBar.set(dayOf(h4[i]),i);}
 const rows=[];
 for(const [day,i] of lastBar){
  if(i<W||i+12>=h4.length)continue;
  const c=h4[i];
  const snap=eng.evaluateAll({symbol:sym,timeframe:'H4',candles:h4.slice(0,i+1),
   benchmarkCandles:h4.slice(0,i+1),peerCandles:{BTCUSDT:h4.slice(0,i+1)},...mk(c),now:c.closeTime});
  const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
  const contrib=defs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
  const ws=contrib.reduce((a,f)=>a+Math.abs(f.weight),0);
  const A=ws>0?Math.tanh(contrib.reduce((a,f)=>a+f.weight*f.normalized,0)/ws):0;
  const raw=(h4[i+12].close-h4[i+1].open)/h4[i+1].open;
  const net=(A>0?1:A<0?-1:0)*raw-FEE-FUND;
  rows.push({as_of:new Date(c.closeTime).toISOString(),alpha:+A.toFixed(8),risk_engine:+snap.riskFilterStrength.toFixed(6),
   target_up:raw>0,hit:(A>0&&raw>0)||(A<0&&raw<0),net:+net.toFixed(8),
   gate_pass:Math.abs(A)>=0.65&&snap.riskFilterStrength>=0.60});
 }
 const up=rows.filter(r=>r.target_up),dn=rows.filter(r=>!r.target_up);
 const longs=rows.filter(r=>r.alpha>0),shorts=rows.filter(r=>r.alpha<0),passed=rows.filter(r=>r.gate_pass);
 res.symbols[sym]={decisions:rows.length,
  accuracy:+(rows.filter(r=>r.hit).length/rows.length).toFixed(4),
  balanced_accuracy:+(((up.filter(r=>r.alpha>0).length/up.length)+(dn.filter(r=>r.alpha<0).length/dn.length))/2).toFixed(4),
  long:{n:longs.length,accuracy:longs.length?+(longs.filter(r=>r.hit).length/longs.length).toFixed(4):null,
   expectancy:longs.length?+(longs.reduce((s,r)=>s+r.net,0)/longs.length).toFixed(8):null},
  short:{n:shorts.length,accuracy:shorts.length?+(shorts.filter(r=>r.hit).length/shorts.length).toFixed(4):null,
   expectancy:shorts.length?+(shorts.reduce((s,r)=>s+r.net,0)/shorts.length).toFixed(8):null},
  gate_signals:passed.length,max_abs_alpha:+Math.max(...rows.map(r=>Math.abs(r.alpha))).toFixed(8),
  max_risk:+Math.max(...rows.map(r=>r.risk_engine)).toFixed(8)};
}
const t=path.join(ROOT,'docs/quant/quant-horizon-h4-descriptive-20261225.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(res,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify(res,null,2));
