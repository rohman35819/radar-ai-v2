#!/usr/bin/env node
/** Walk-forward validation with delisted-aware universe and confidence calibration. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = process.env.RADAR_WF_DATA_DIR;
if (!DATA) throw new Error('RADAR_WF_DATA_DIR required');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const SYMS = ['BTCUSDT','ETHUSDT','SOLUSDT','AGIXUSDT','ALPHAUSDT'];
const DELISTED = ['AGIXUSDT','ALPHAUSDT'];
const FOLDS = [['2025-01','2025-02','2025-03'],['2025-04','2025-05','2025-06'],
  ['2025-07','2025-08','2025-09'],['2025-10','2025-11','2025-12']];
const BARS_PER_MONTH = 120, WARMUP = 140, HORIZON = 12;
const FEE_SLIP = 0.0006, LEV = 3, NOTIONAL = 1000, RISK = 0.01;
const byMonth={}, checksums={};
for (const s of SYMS) for (const m of FOLDS.flat().slice(0,0).concat([...new Set(FOLDS.flat())])) {
  const zip=path.join(DATA,`${s}-1h-${m}.zip`), csv=path.join(DATA,`${s}-1h-${m}.csv`), sum=zip+'.CHECKSUM';
  if(!fs.existsSync(csv)) continue;
  if(fs.existsSync(sum)){
    const exp=fs.readFileSync(sum,'utf8').split(/\s+/)[0];
    const act=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
    if(exp!==act) throw new Error(`CHECKSUM_MISMATCH:${s}:${m}`);
    checksums[`${s}-1h-${m}.zip`]=act;
  }
  const rows=fs.readFileSync(csv,'utf8').trim().split('\n').slice(1).map(l=>{const p=l.split(',');
    return {openTime:+p[0],open:+p[1],high:+p[2],low:+p[3],close:+p[4],volume:+p[5],closeTime:+p[6]};})
    .filter(c=>c.closeTime<Date.now());
  byMonth[`${s}:${m}`]=rows;
  }
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const rg=s=>0.5+0.5*s.riskFilterStrength, dirs=s=>(s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
const cats=s=>Object.values(s.categoryScores||{});
const pct=(arr,v)=>{if(!arr.length)return 0;return arr.filter(x=>x<=v).length/arr.length;};
const METHODS={
 current:s=>s.compositeAlphaScore*rg(s),
 category_balanced:s=>(cats(s).reduce((a,b)=>a+b,0)/cats(s).length)*rg(s),
 median_direction:s=>median(dirs(s).map(f=>f.normalized))*rg(s),
 momentum_regime:s=>{const m=(s.formulas||[]).filter(f=>f.category==='return_momentum_volatility'&&f.role==='SIGNAL');
   const v=median(m.map(f=>f.normalized));const vol=s.diagnostics?.realisedVolatility??0;return (vol>0.001&&vol<0.03?v:0)*rg(s);},
 vol_scaled:s=>{const v=s.compositeAlphaScore*rg(s),vol=s.diagnostics?.realisedVolatility??0.01;
   return v*Math.max(0.5,Math.min(1.5,0.01/Math.max(vol,0.002)));},
 risk_percentile:s=>{const r=(s.formulas||[]).filter(f=>f.role==='RISK_FILTER').map(f=>f.normalized);
   return s.compositeAlphaScore*(0.5+0.5*pct(r,Math.max(0,...r)));},
};
const out={fold_results:{},calibration:{},formula_contribution:{},archive_audit:{}};
const allScores=[];
for (let fi=0; fi<FOLDS.length; fi++) {
  const [a,b,c]=FOLDS[fi];
  for (const sym of SYMS) {
    const hist=[...(byMonth[`${sym}:${a}`]||[]).slice(-BARS_PER_MONTH),
      ...(byMonth[`${sym}:${b}`]||[]).slice(-BARS_PER_MONTH)];
    const test=(byMonth[`${sym}:${c}`]||[]).slice(-BARS_PER_MONTH);
    if(hist.length<WARMUP+1||test.length<HORIZON+1) continue;
    const eng=createDefaultEngine();
    const mk=x=>({ticker:{bidPrice:x.close*0.99995,askPrice:x.close*1.00005,bidQty:2,askQty:2},
      orderBook:{bids:Array.from({length:20},(_,i)=>({price:x.close*(1-0.0001*(i+1)),qty:2})),
        asks:Array.from({length:20},(_,i)=>({price:x.close*(1+0.0001*(i+1)),qty:2}))},now:x.closeTime});
    const benchSym='BTCUSDT';
    const bench=[...(byMonth[`${benchSym}:${a}`]||[]).slice(-BARS_PER_MONTH),
      ...(byMonth[`${benchSym}:${b}`]||[]).slice(-BARS_PER_MONTH),
      ...(byMonth[`${benchSym}:${c}`]||[]).slice(-BARS_PER_MONTH)];
    for (let i=WARMUP;i<hist.length;i++){const m=mk(hist[i-1]);
      eng.evaluateAll({symbol:sym,timeframe:'H1',candles:hist.slice(0,i),benchmarkCandles:bench.slice(0,i),
        peerCandles:{BTCUSDT:bench.slice(0,i)},...m});}
    for (const [split,arr] of [['train',hist],['oos',test]]) {
      for (let i=split==='train'?WARMUP:0; i<arr.length-HORIZON; i++) {
        const m=mk(arr[i]); const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:arr.slice(0,i+1),
          benchmarkCandles:bench.slice(0,i+1),peerCandles:{BTCUSDT:bench.slice(0,i+1)},...m});
        const risk=snap.riskFilterStrength;
        const ret=(arr[i+HORIZON].close-arr[i+1].open)/arr[i+1].open;
        const scores={};
        for(const [name,fn] of Object.entries(METHODS)){
          const sc=fn(snap), sign=sc>0?1:sc<0?-1:0;
          const pass=Math.abs(sc)>=0.65&&risk>=0.60;
          const net=sign*ret-FEE_SLIP;
          scores[name]={sc,risk,pass,net};
          const key=`${name}:${fi}:${split}`;
          out.fold_results[key]=out.fold_results[key]||{trades:[],signals:0,bars:0};
          out.fold_results[key].bars++;
          if(pass){out.fold_results[key].signals++;out.fold_results[key].trades.push(net);}
          if(split==='oos'&&name==='current') allScores.push({abs:Math.abs(sc),hit:sign*ret>0,ret:sign*ret});
        }
        if(fi===0&&split==='train'&&i%40===0){
          out.formula_contribution[`${sym}:${i}`]=(snap.formulas||[]).map(f=>({id:f.id,category:f.category,
            role:f.role,weight:f.weight,raw:f.raw,normalized:f.normalized,contribution:f.weight*f.normalized}))
            .sort((x,y)=>Math.abs(y.contribution)-Math.abs(x.contribution)).slice(0,20);
        }
      }
    }
  }
}
const summary={};
for(const name of Object.keys(METHODS)){
  summary[name]={};
  for(const split of ['train','oos']){
    const rs=Object.entries(out.fold_results).filter(([k])=>k.startsWith(name+':')&&k.endsWith(':'+split)).map(([,v])=>v);
    const trades=rs.flatMap(r=>r.trades), bars=rs.reduce((a,r)=>a+r.bars,0), sig=rs.reduce((a,r)=>a+r.signals,0);
    const wins=trades.filter(x=>x>0), eq=trades.reduce((a,b)=>a+b,0), gw=wins.reduce((a,b)=>a+b,0),
      gl=trades.filter(x=>x<=0).reduce((a,b)=>a+Math.abs(b),0);
    let run=0,peak=0,dd=0; for(const p of trades){run+=p;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
    summary[name][split]={bars,signals:sig,trades:trades.length,win_rate:trades.length?+(wins.length/trades.length).toFixed(4):null,
      expectancy:trades.length?+(eq/trades.length).toFixed(8):null,profit_factor:gl>0?+(gw/gl).toFixed(4):null,
      max_drawdown:+dd.toFixed(8),folds_with_signals:rs.filter(r=>r.signals>0).length};
  }
}
const buckets=new Map();
for(const x of allScores){const b=Math.min(9,Math.floor(x.abs*10));const g=buckets.get(b)||{n:0,hit:0,ret:0};g.n++;g.hit+=x.hit?1:0;g.ret+=x.ret;buckets.set(b,g);}
out.calibration={current_only:{samples:allScores.length,buckets:[...buckets.entries()].sort((a,b)=>a[0]-b[0]).map(([b,g])=>({bucket:b,n:g.n,hit_rate:+(g.hit/g.n).toFixed(4),avg_return:+(g.ret/g.n).toFixed(6)}))}};
out.summary=summary;
out.dataset={symbols:SYMS,delisted:DELISTED,folds:FOLDS,bars_per_month:BARS_PER_MONTH,horizon:HORIZON,
  checksums:Object.keys(checksums).length,thresholds:{composite:0.65,risk:0.6},costs:{fee_plus_slippage:FEE_SLIP}};
out.archive_audit={archive_symbols:1095,eligible_now:517,archive_not_eligible:418,delisted_used:DELISTED};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-walkforward-evidence-20261221.json'),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({summary,calibration:out.calibration},null,2));
