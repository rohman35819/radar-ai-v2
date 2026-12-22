#!/usr/bin/env node
/** Pre-registered symbol-disjoint calibration experiment. No production change. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.RADAR_CALIB2_DATA_DIR;
if(!DIR) throw new Error('RADAR_CALIB2_DATA_DIR required');
const PROTOCOL='8022ea8adef867588a9a5dfdc2c694c26cb6a35f';
const split=JSON.parse(fs.readFileSync(path.join(DIR,'split.json'),'utf8'));
const WORKER=Number(process.env.RADAR_CALIB2_WORKER||0), WORKERS=Number(process.env.RADAR_CALIB2_WORKERS||4);
const PARTS=path.join(DIR,'parts');fs.mkdirSync(PARTS,{recursive:true});
const { createDefaultEngine }=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const MONTHS=['2025-05','2025-06','2025-07','2025-08','2025-09','2025-10','2025-11','2025-12'];
const BARS=60,WARMUP=140,HORIZON=12,FEE_SLIP=0.0006,FUNDING=0.0001/3,DELIST_SHOCK=0.02;
const SURV=new Set(['BTCUSDT','ETHUSDT','SOLUSDT']);
const load=(sym,m)=>{
 const zip=path.join(DIR,'data',`${sym}-1h-${m}.zip`),csv=path.join(DIR,'data',`${sym}-1h-${m}.csv`),sum=zip+'.CHECKSUM';
 if(!fs.existsSync(csv))return null;
 if(fs.existsSync(sum)){
  const exp=fs.readFileSync(sum,'utf8').split(/\s+/)[0],act=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  if(exp!==act)throw new Error('CHECKSUM_MISMATCH:'+sym+':'+m);
 }
 return fs.readFileSync(csv,'utf8').trim().split('\n').slice(1).map(l=>{const p=l.split(',');
  return {openTime:+p[0],open:+p[1],high:+p[2],low:+p[3],close:+p[4],volume:+p[5],closeTime:+p[6]};})
  .filter(c=>c.closeTime<Date.now()).slice(-BARS);
};
const median=a=>{if(!a.length)return 0;const v=[...a].sort((x,y)=>x-y),m=Math.floor(v.length/2);return v.length%2?v[m]:(v[m-1]+v[m])/2;};
const rg=s=>0.5+0.5*s.riskFilterStrength,dirs=s=>(s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
const cats=s=>Object.values(s.categoryScores||{});
const pct=(a,v)=>a.length?a.filter(x=>x<=v).length/a.length:0;
const M={current:s=>s.compositeAlphaScore*rg(s),
 category_balanced:s=>(cats(s).reduce((a,b)=>a+b,0)/cats(s).length)*rg(s),
 median_direction:s=>median(dirs(s).map(f=>f.normalized))*rg(s),
 momentum_regime:s=>{const m=(s.formulas||[]).filter(f=>f.category==='return_momentum_volatility'&&f.role==='SIGNAL');
  const v=median(m.map(f=>f.normalized)),vol=s.diagnostics?.realisedVolatility??0;return (vol>0.001&&vol<0.03?v:0)*rg(s);},
 vol_scaled:s=>{const v=s.compositeAlphaScore*rg(s),vol=s.diagnostics?.realisedVolatility??0.01;
  return v*Math.max(0.5,Math.min(1.5,0.01/Math.max(vol,0.002)));},
 risk_percentile:s=>{const r=(s.formulas||[]).filter(f=>f.role==='RISK_FILTER').map(f=>f.normalized);
  return s.compositeAlphaScore*(0.5+0.5*pct(r,Math.max(0,...r)));}};
const SPLITS={train:['2025-07','2025-07'],validation:['2025-08','2025-09'],oos:['2025-10','2025-12']};
const tasks=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string').flatMap(([group,syms])=>syms.map(sym=>({group,sym})));
const mine=tasks.filter((_,i)=>i%WORKERS===WORKER);
for(const {group,sym} of mine){
 const part=path.join(PARTS,`${group}:${sym}.json`);
 if(fs.existsSync(part)){console.log('SKIP',group,sym);continue;}
 const t0=Date.now();
 const series=[];let bad=0;
 for(const m of MONTHS){const r=load(sym,m);if(r)series.push({m,rows:r});else bad++;}
 if(bad>0){const obj={group,sym,unavailable:bad,res:{},scoreData:{train:[],validation:[],oos:[]}};
   fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);continue;}
 const candles=series.flatMap(x=>x.rows);
 const monthOf=i=>series.find(x=>x.rows.some(r=>r.openTime===candles[i].openTime))?.m;
 const [sStart,sEnd]=SPLITS[group];
 const eng=createDefaultEngine();
 const mk=x=>({ticker:{bidPrice:x.close*0.99995,askPrice:x.close*1.00005,bidQty:2,askQty:2},
  orderBook:{bids:Array.from({length:20},(_,i)=>({price:x.close*(1-0.0001*(i+1)),qty:2})),
   asks:Array.from({length:20},(_,i)=>({price:x.close*(1+0.0001*(i+1)),qty:2}))},now:x.closeTime});
 for(let i=WARMUP;i<candles.length;i++){const m=mk(candles[i-1]);
  eng.evaluateAll({symbol:sym,timeframe:'H1',candles:candles.slice(0,i),benchmarkCandles:candles.slice(0,i),
   peerCandles:{BTCUSDT:candles.slice(0,i)},...m});}
 const symRes={},scoreData={train:[],validation:[],oos:[]};
 for(let i=WARMUP;i<candles.length-HORIZON;i++){
  const mKey=monthOf(i);if(mKey<sStart||mKey>sEnd)continue;
  const m=mk(candles[i]);
  const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:candles.slice(0,i+1),benchmarkCandles:candles.slice(0,i+1),
   peerCandles:{BTCUSDT:candles.slice(0,i+1)},...m});
  const risk=snap.riskFilterStrength;
  let ret=(candles[i+HORIZON].close-candles[i+1].open)/candles[i+1].open;
  if(group==='oos'&&!SURV.has(sym)&&mKey==='2025-12')ret-=DELIST_SHOCK;
  for(const [name,fn] of Object.entries(M)){
   const sc=fn(snap),sign=sc>0?1:sc<0?-1:0,pass=Math.abs(sc)>=0.65&&risk>=0.60;
   const net=sign*ret-FEE_SLIP-FUNDING*HORIZON;
   const key=`${name}:${group}`;symRes[key]=symRes[key]||{trades:[],signals:0,bars:0};
   symRes[key].bars++;
   if(pass){symRes[key].signals++;symRes[key].trades.push(net);}
   if(name==='current')scoreData[group].push({abs:Math.abs(sc),y:sign*ret>0});
  }
 }
 const obj={group,sym,completed_at:new Date().toISOString(),duration_ms:Date.now()-t0,res:symRes,scoreData};
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',group,sym,'ms',obj.duration_ms);
}
