#!/usr/bin/env node
/** Extended paper-forward validation on latest real USD-M bars, isolated from production. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/,'');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE required');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const { buildQuantSignal } = await import(new URL('./supabase/functions/nexus-quant-agent/signal.js', `file://${ROOT}/`).href);
const SYMS = ['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','BNBUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','DOTUSDT'];
const TFS = [['M30','30m',1_800_000],['H1','1h',3_600_000],['H4','4h',14_400_000]];
const LOOKBACK = 24, HORIZON = 12, FEE_SLIP = 0.0004 + 0.0002;
const get = (ep,p={}) => JSON.parse(execFileSync('curl',['-sS','--fail','--max-time','25',
  `${BASE}?${new URLSearchParams({path:ep,...p})}`],{encoding:'utf8',maxBuffer:40*1024*1024}));
const parse = (raw) => raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const rg=s=>0.5+0.5*s.riskFilterStrength, dirs=s=>(s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
const cats=s=>Object.values(s.categoryScores||{});
const M={current:s=>s.compositeAlphaScore*rg(s),
 category_balanced:s=>(cats(s).reduce((a,b)=>a+b,0)/cats(s).length)*rg(s),
 median_direction:s=>median(dirs(s).map(f=>f.normalized))*rg(s),
 momentum_regime:s=>{const m=(s.formulas||[]).filter(f=>f.category==='return_momentum_volatility'&&f.role==='SIGNAL');
   const v=median(m.map(f=>f.normalized));const vol=s.diagnostics?.realisedVolatility??0;return (vol>0.001&&vol<0.03?v:0)*rg(s);}};
const rows=[];
for (const [tf,iv,ms] of TFS) {
  const bench=parse(get('/fapi/v1/klines',{symbol:'BTCUSDT',interval:iv,limit:'300'}));
  for (const symbol of SYMS) {
    try {
      const candles=parse(get('/fapi/v1/klines',{symbol,interval:iv,limit:'300'}));
      if(candles.length<170) throw new Error('INSUFFICIENT_CANDLES');
      const eng=createDefaultEngine();
      const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
        orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
          asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))},now:c.closeTime});
      for(let i=140;i<candles.length;i++){const m=mk(candles[i-1]);
        eng.evaluateAll({symbol,timeframe:tf,candles:candles.slice(0,i),benchmarkCandles:bench.slice(0,i),
          peerCandles:{BTCUSDT:bench.slice(0,i)},...m});}
      const start=Math.max(140,candles.length-LOOKBACK);
      for(let i=start;i<candles.length-HORIZON;i++){
        const m=mk(candles[i]);
        const snap=eng.evaluateAll({symbol,timeframe:tf,candles:candles.slice(0,i+1),benchmarkCandles:bench.slice(0,i+1),
          peerCandles:{BTCUSDT:bench.slice(0,i+1)},...m});
        const risk=snap.riskFilterStrength;
        for(const [name,fn] of Object.entries(M)){
          const score=fn(snap); if(Math.abs(score)<0.65||risk<0.60) continue;
          const sign=score>0?1:-1, entry=candles[i+1].open, exit=candles[i+HORIZON].close;
          const ret=sign*(exit-entry)/entry-FEE_SLIP;
          rows.push({symbol,timeframe:tf,method:name,as_of:new Date(candles[i].closeTime).toISOString(),
            score:+score.toFixed(6),risk:+risk.toFixed(6),ret_net:+ret.toFixed(8)});
        }
      }
    } catch(e) { rows.push({symbol,timeframe:tf,method:'ERROR',error:String(e.message||e).slice(0,160)}); }
  }
}
const summary={};
for(const name of Object.keys(M)){
  const r=rows.filter(x=>x.method===name&&Number.isFinite(x.ret_net));
  const wins=r.filter(x=>x.ret_net>0), eq=r.reduce((a,b)=>a+b.ret_net,0);
  summary[name]={samples:r.length,combos:new Set(r.map(x=>x.symbol+':'+x.timeframe)).size,
    win_rate:r.length?+(wins.length/r.length).toFixed(4):null,expectancy:r.length?+(eq/r.length).toFixed(8):null,
    total_return:+(eq).toFixed(8)};
}
const ev={generated_at:new Date().toISOString(),source:'real public USD-M via allowlisted Hostless proxy',
  lookback_bars_per_combo:LOOKBACK,horizon_bars:HORIZON,combinations:SYMS.length*TFS.length,
  thresholds:{composite:0.65,risk:0.6},costs:{fee_plus_slippage_per_trade:FEE_SLIP},summary,rows};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-forward-extended-20261221.json'),JSON.stringify(ev,null,2)+'\n');
console.log(JSON.stringify({combinations:ev.combinations,summary},null,2));
