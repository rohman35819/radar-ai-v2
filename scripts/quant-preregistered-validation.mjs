#!/usr/bin/env node
/** Pre-registered delisted-aware Quant validation. Protocol hash pinned in evidence. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = process.env.RADAR_PREREG_DATA_DIR;
if (!DATA) throw new Error('RADAR_PREREG_DATA_DIR required');
const PROTOCOL_SHA = '4519df8e8b2cd96c8cc5d04032c72ab67e3f914f';
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const SURV = ['BTCUSDT','ETHUSDT','SOLUSDT'];
const DELIST = ['1000000BOBUSDT','1000WHYUSDT','1000XUSDT','42USDT','A2ZUSDT','ACXUSDT'];
const SYMS = [...SURV, ...DELIST];
const FOLDS = [['2025-01','2025-02','2025-03'],['2025-04','2025-05','2025-06'],
  ['2025-07','2025-08','2025-09'],['2025-10','2025-11','2025-12']];
const BARS = 120, WARMUP = 140, HORIZON = 12, FEE_SLIP = 0.0006, DELIST_SHOCK = 0.02;
const load=(sym,month)=>{
  const zip=path.join(DATA,`${sym}-1h-${month}.zip`), csv=path.join(DATA,`${sym}-1h-${month}.csv`), sum=zip+'.CHECKSUM';
  if(!fs.existsSync(csv)) return null;
  if(fs.existsSync(sum)){
    const exp=fs.readFileSync(sum,'utf8').split(/\s+/)[0];
    const act=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
    if(exp!==act) throw new Error(`CHECKSUM_MISMATCH:${sym}:${month}`);
  }
  return fs.readFileSync(csv,'utf8').trim().split('\n').slice(1).map(l=>{const p=l.split(',');
    return {openTime:+p[0],open:+p[1],high:+p[2],low:+p[3],close:+p[4],volume:+p[5],closeTime:+p[6]};})
    .filter(c=>c.closeTime<Date.now()).slice(-BARS);
};
const availability={};
for(const s of SYMS){availability[s]={};for(const m of [...new Set(FOLDS.flat())]){
  const r=load(s,m); availability[s][m]=r?r.length:0;}}
const median=a=>{if(!a.length)return 0;const v=[...a].sort((x,y)=>x-y),m=Math.floor(v.length/2);return v.length%2?v[m]:(v[m-1]+v[m])/2;};
const rg=s=>0.5+0.5*s.riskFilterStrength, dirs=s=>(s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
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
const out={protocol_sha:PROTOCOL_SHA,dataset:{survivors:SURV,delisted:DELIST,availability,
  folds:FOLDS,bars_per_month:BARS,warmup:WARMUP,horizon:HORIZON,fees:FEE_SLIP,delisting_shock:DELIST_SHOCK},
  fold_results:{},calibration:{},formula_contribution:{},data_unavailable:{}};
const scoreData={train:[],oos:[]};
for(let fi=0;fi<FOLDS.length;fi++){
  const [a,b,c]=FOLDS[fi];
  for(const sym of SYMS){
    if(!availability[sym][a]||!availability[sym][b]||!availability[sym][c]){
      out.data_unavailable[`${sym}:${fi}`]=['NO_MONTHLY_DATA',a,b,c].filter((x,i)=>i===0||!availability[sym][x]);
      continue;
    }
    const hist=[...load(sym,a),...load(sym,b)];
    const test=load(sym,c);
    const bench=[...(load('BTCUSDT',a)||[]),...(load('BTCUSDT',b)||[]),...(load('BTCUSDT',c)||[])];
    if(hist.length<WARMUP+1||bench.length<WARMUP+1){out.data_unavailable[`${sym}:${fi}`]='INSUFFICIENT_WARMUP';continue;}
    const eng=createDefaultEngine();
    const mk=x=>({ticker:{bidPrice:x.close*0.99995,askPrice:x.close*1.00005,bidQty:2,askQty:2},
      orderBook:{bids:Array.from({length:20},(_,i)=>({price:x.close*(1-0.0001*(i+1)),qty:2})),
        asks:Array.from({length:20},(_,i)=>({price:x.close*(1+0.0001*(i+1)),qty:2}))},now:x.closeTime});
    for(let i=WARMUP;i<hist.length;i++){const m=mk(hist[i-1]);
      eng.evaluateAll({symbol:sym,timeframe:'H1',candles:hist.slice(0,i),benchmarkCandles:bench.slice(0,i),
        peerCandles:{BTCUSDT:bench.slice(0,i)},...m});}
    const lastMonth=Object.keys(availability[sym]).filter(m=>availability[sym][m]>0).sort().at(-1);
    for(const [split,arr] of [['train',hist],['oos',test]]){
      for(let i=split==='train'?WARMUP:0;i<arr.length-HORIZON;i++){
        const m=mk(arr[i]);
        const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:arr.slice(0,i+1),benchmarkCandles:bench.slice(0,i+1),
          peerCandles:{BTCUSDT:bench.slice(0,i+1)},...m});
        const risk=snap.riskFilterStrength;
        let ret=(arr[i+HORIZON].close-arr[i+1].open)/arr[i+1].open;
        if(split==='oos'&&c===lastMonth) ret-=DELIST_SHOCK;
        for(const [name,fn] of Object.entries(M)){
          const sc=fn(snap),sign=sc>0?1:sc<0?-1:0,pass=Math.abs(sc)>=0.65&&risk>=0.60;
          const net=sign*ret-FEE_SLIP;
          const key=`${name}:${fi}:${split}`;
          out.fold_results[key]=out.fold_results[key]||{trades:[],signals:0,bars:0};
          out.fold_results[key].bars++; if(pass){out.fold_results[key].signals++;out.fold_results[key].trades.push(net);}
          if(name==='current') scoreData[split].push({abs:Math.abs(sc),y:sign*ret>0,ret:sign*ret});
        }
        if(fi===0&&split==='train'&&i%40===0){
          out.formula_contribution[`${sym}:${i}`]=(snap.formulas||[]).map(f=>({id:f.id,category:f.category,
            role:f.role,weight:f.weight,normalized:f.normalized,contribution:f.weight*f.normalized}))
            .sort((x,y)=>Math.abs(y.contribution)-Math.abs(x.contribution)).slice(0,15);
        }
      }
    }
  }
}
const summary={};
for(const name of Object.keys(M)){
  summary[name]={};
  for(const split of ['train','oos']){
    const rs=Object.entries(out.fold_results).filter(([k])=>k.startsWith(name+':')&&k.endsWith(':'+split)).map(([,v])=>v);
    const tr=rs.flatMap(r=>r.trades),bars=rs.reduce((a,r)=>a+r.bars,0),sig=rs.reduce((a,r)=>a+r.signals,0);
    const w=tr.filter(x=>x>0),eq=tr.reduce((a,b)=>a+b,0),gw=w.reduce((a,b)=>a+b,0),gl=tr.filter(x=>x<=0).reduce((a,b)=>a+Math.abs(b),0);
    let run=0,peak=0,dd=0;for(const p of tr){run+=p;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
    summary[name][split]={bars,signals:sig,trades:tr.length,win_rate:tr.length?+(w.length/tr.length).toFixed(4):null,
      expectancy:tr.length?+(eq/tr.length).toFixed(8):null,profit_factor:gl>0?+(gw/gl).toFixed(4):null,
      max_drawdown:+dd.toFixed(8),folds_with_signals:rs.filter(r=>r.signals>0).length};
  }
}
const sig=x=>1/(1+Math.exp(-x));
let a=0,b=0;const lr=0.01;
for(let e=0;e<300;e++){let ga=0,gb=0;for(const d of scoreData.train){const p=sig(a+b*d.abs),err=(d.y?1:0)-p;ga+=err;gb+=err*d.abs;}
  a+=lr*ga/scoreData.train.length;b+=lr*gb/scoreData.train.length;}
const bins=Array.from({length:10},()=>({n:0,p:0,y:0}));
for(const d of scoreData.oos){const p=sig(a+b*d.abs),i=Math.min(9,Math.floor(p*10));bins[i].n++;bins[i].p+=p;bins[i].y+=d.y?1:0;}
const reliability=bins.filter(x=>x.n).map(x=>({n:x.n,pred:+(x.p/x.n).toFixed(4),obs:+(x.y/x.n).toFixed(4)}));
const ece=scoreData.oos.length?reliability.reduce((s,x)=>s+x.n/scoreData.oos.length*Math.abs(x.pred-x.obs),0):null;
const brier=scoreData.oos.length?scoreData.oos.reduce((s,d)=>s+Math.pow(sig(a+b*d.abs)-(d.y?1:0),2),0)/scoreData.oos.length:null;
const brierBaseline=scoreData.oos.length?scoreData.oos.reduce((s,d)=>s+Math.pow(0.5-(d.y?1:0),2),0)/scoreData.oos.length:null;
out.calibration={samples_train:scoreData.train.length,samples_oos:scoreData.oos.length,
  logistic:{intercept:+a.toFixed(6),slope:+b.toFixed(6)},reliability_curve:reliability,
  brier:+brier.toFixed(6),brier_baseline:+brierBaseline.toFixed(6),ece:+ece.toFixed(6)};
out.summary=summary;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-preregistered-evidence-20261222.json'),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({summary,calibration:out.calibration,data_unavailable:out.data_unavailable},null,2));
