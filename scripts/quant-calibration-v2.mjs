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
const res={}, scoreData={train:[],validation:[],oos:[]}, unavailable=[];
for(const [group,symbols] of Object.entries(split)){
 if(!Array.isArray(symbols))continue;
 for(const sym of symbols){
  const series=[];let bad=0;
  for(const m of MONTHS){const r=load(sym,m);if(r)series.push({m,rows:r});else bad++;}
  if(bad>0){unavailable.push({sym,missing:bad});continue;}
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
    const key=`${name}:${group}`;res[key]=res[key]||{trades:[],signals:0,bars:0,symbols:new Set()};
    res[key].bars++;res[key].symbols.add(sym);
    if(pass){res[key].signals++;res[key].trades.push(net);}
    if(name==='current')scoreData[group].push({abs:Math.abs(sc),y:sign*ret>0});
   }
  }
 }
}
const summary={};
for(const name of Object.keys(M)){summary[name]={};for(const g of ['train','validation','oos']){
 const r=res[`${name}:${g}`]||{trades:[],signals:0,bars:0,symbols:new Set()};
 const tr=r.trades,w=tr.filter(x=>x>0),eq=tr.reduce((a,b)=>a+b,0),gw=w.reduce((a,b)=>a+b,0),gl=tr.filter(x=>x<=0).reduce((a,b)=>a+Math.abs(b),0);
 let run=0,peak=0,dd=0;for(const p of tr){run+=p;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 summary[name][g]={bars:r.bars,symbols:r.symbols.size,signals:r.signals,trades:tr.length,
  win_rate:tr.length?+(w.length/tr.length).toFixed(4):null,expectancy:tr.length?+(eq/tr.length).toFixed(8):null,
  profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8)};}}
const sig=x=>1/(1+Math.exp(-x));
let a=0,b=0;const lr=0.01;
for(let e=0;e<300;e++){let ga=0,gb=0;for(const d of scoreData.train){const p=sig(a+b*d.abs),err=(d.y?1:0)-p;ga+=err;gb+=err*d.abs;}
 a+=lr*ga/scoreData.train.length;b+=lr*gb/scoreData.train.length;}
const brierOf=(arr,pred)=>arr.reduce((s,d)=>s+Math.pow(pred(d)-(d.y?1:0),2),0)/arr.length;
const valLog=brierOf(scoreData.validation,d=>sig(a+b*d.abs)),valConst=brierOf(scoreData.validation,()=>0.5);
const chosen=valLog<valConst?'logistic':'constant';
const pred=chosen==='logistic'?(d=>sig(a+b*d.abs)):(()=>0.5);
const bins=Array.from({length:10},()=>({n:0,p:0,y:0}));
for(const d of scoreData.oos){const p=pred(d),i=Math.min(9,Math.floor(p*10));bins[i].n++;bins[i].p+=p;bins[i].y+=d.y?1:0;}
const reliability=bins.filter(x=>x.n).map(x=>({n:x.n,pred:+(x.p/x.n).toFixed(4),obs:+(x.y/x.n).toFixed(4)}));
const ece=scoreData.oos.length?reliability.reduce((s,x)=>s+x.n/scoreData.oos.length*Math.abs(x.pred-x.obs),0):null;
const out={generated_at:new Date().toISOString(),protocol_sha:PROTOCOL,split,
 dataset:{months:MONTHS,bars_per_month:BARS,warmup:WARMUP,horizon:HORIZON,
  costs:{fee_slippage:FEE_SLIP,funding_per_bar:FUNDING,delisting_shock:DELIST_SHOCK},unavailable},
 samples:{train:scoreData.train.length,validation:scoreData.validation.length,oos:scoreData.oos.length},
 calibration:{chosen_on_validation:chosen,train_logistic:{intercept:+a.toFixed(6),slope:+b.toFixed(6)},
  val_brier_logistic:+valLog.toFixed(6),val_brier_constant:+valConst.toFixed(6),
  oos_brier:+brierOf(scoreData.oos,pred).toFixed(6),oos_brier_baseline:+brierOf(scoreData.oos,()=>0.5).toFixed(6),
  oos_ece:+ece.toFixed(6),reliability_curve:reliability},
 summary};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({samples:out.samples,calibration:out.calibration,summary},null,2));
