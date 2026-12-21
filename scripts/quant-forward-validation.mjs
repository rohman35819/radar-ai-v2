#!/usr/bin/env node
/** Bounded paper-forward validation of research candidates on latest real bars. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/,'');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE required');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const get = (ep,p={}) => JSON.parse(execFileSync('curl',['-sS','--fail','--max-time','25',
  `${BASE}?${new URLSearchParams({path:ep,...p})}`],{encoding:'utf8',maxBuffer:40*1024*1024}));
const SYMS = ['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','BNBUSDT'];
const benchRaw = get('/fapi/v1/klines',{symbol:'BTCUSDT',interval:'1h',limit:'300'});
const bench = benchRaw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const rg=s=>0.5+0.5*s.riskFilterStrength, dirs=s=>(s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
const cats=s=>Object.values(s.categoryScores||{});
const M={current:s=>s.compositeAlphaScore*rg(s),
 category_balanced:s=>(cats(s).reduce((a,b)=>a+b,0)/cats(s).length)*rg(s),
 median_direction:s=>median(dirs(s).map(f=>f.normalized))*rg(s),
 momentum_regime:s=>{const m=(s.formulas||[]).filter(f=>f.category==='return_momentum_volatility'&&f.role==='SIGNAL');
   const v=median(m.map(f=>f.normalized));const vol=s.diagnostics?.realisedVolatility??0;return (vol>0.001&&vol<0.03?v:0)*rg(s);}};
const results=[];
for(const symbol of SYMS){
  const raw=get('/fapi/v1/klines',{symbol,interval:'1h',limit:'300'});
  const candles=raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
  const eng=createDefaultEngine();
  const mk=(c)=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
    orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
      asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))},now:c.closeTime});
  for(let i=140;i<candles.length;i++){
    const m=mk(candles[i-1]);
    eng.evaluateAll({symbol,timeframe:'H1',candles:candles.slice(0,i),benchmarkCandles:bench.slice(0,i),
      peerCandles:{BTCUSDT:bench.slice(0,i)},...m});
  }
  const m=mk(candles.at(-1));
  const snap=eng.evaluateAll({symbol,timeframe:'H1',candles,benchmarkCandles:bench,peerCandles:{BTCUSDT:bench},...m});
  const row={symbol,as_of:new Date(candles.at(-1).closeTime).toISOString(),risk:snap.riskFilterStrength,scores:{}};
  for(const [name,fn] of Object.entries(M)){const v=fn(snap);row.scores[name]={score:+v.toFixed(6),
    pass_direction:Math.abs(v)>=0.65,pass_risk:snap.riskFilterStrength>=0.60,
    signal_ready:Math.abs(v)>=0.65&&snap.riskFilterStrength>=0.60};}
  results.push(row);
}
const ev={generated_at:new Date().toISOString(),source:'real public USD-M via allowlisted Hostless proxy',
  thresholds:{composite:0.65,risk:0.6},symbols:SYMS,results};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-forward-validation-20261221.json'),JSON.stringify(ev,null,2)+'\n');
console.log(JSON.stringify({symbols:SYMS.length,signal_ready:results.flatMap(r=>Object.entries(r.scores).filter(([,v])=>v.signal_ready).map(([m])=>r.symbol+':'+m))},null,2));
