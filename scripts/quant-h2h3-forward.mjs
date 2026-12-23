#!/usr/bin/env node
/** Live real-book forward check for H2+H3 arms (BTC/ETH/SOL). */
import { execFile } from 'node:child_process';import { promisify } from 'node:util';
import fs from 'node:fs';import path from 'node:path';
const run=promisify(execFile);
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const BASE=(process.env.RADAR_BINANCE_PROXY_BASE||'').replace(/\/$/,'');
const DIR=process.env.H2H3_DATA_DIR;
if(!BASE.startsWith('https://')||!DIR)throw new Error('RADAR_BINANCE_PROXY_BASE and H2H3_DATA_DIR required');
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const get=async(ep,p={})=>{const q=new URLSearchParams({path:ep,...p});let last;
 for(let a=0;a<4;a++){try{const {stdout}=await run('curl',['-sS','--fail','--max-time','20',`${BASE}?${q}`],
  {encoding:'utf8',maxBuffer:40*1024*1024});return JSON.parse(stdout);}catch(e){last=e;await new Promise(r=>setTimeout(r,400*(a+1)));}}
 throw last;};
const parse=raw=>raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const pct=(a,v)=>a.length?a.filter(x=>x<=v).length/a.length:0;
const regime=closes=>{const w=closes.slice(-140),rets=[];
 for(let i=1;i<w.length;i++)rets.push(Math.log(w[i]/w[i-1]));
 const mu=rets.reduce((a,b)=>a+b,0)/rets.length,vol=Math.sqrt(rets.reduce((a,b)=>a+(b-mu)**2,0)/rets.length)*Math.sqrt(24*365);
 const xs=Array.from({length:w.length},(_,i)=>i),xm=(w.length-1)/2,ym=w.reduce((a,b)=>a+b,0)/w.length;
 let num=0,den=0;for(let i=0;i<w.length;i++){num+=(xs[i]-xm)*(w[i]-ym);den+=(xs[i]-xm)**2;}
 const sd=Math.sqrt(w.reduce((a,b)=>a+(b-ym)**2,0)/w.length)||1e-9;
 return {pass:vol>=0.2&&vol<=1&&Math.abs((den>0?num/den:0)*w.length/sd)>=0.5,vol:+vol.toFixed(6)};};
const rows=[],requestCount={klines:0,bookTicker:0,depth:0};
for(const sym of ['BTCUSDT','ETHUSDT','SOLUSDT']){
 requestCount.klines++;const raw=parse(await get('/fapi/v1/klines',{symbol:sym,interval:'1h',limit:'300'}));
 requestCount.bookTicker++;requestCount.depth++;
 const [tick,dep]=await Promise.all([get('/fapi/v1/ticker/bookTicker',{symbol:sym}),get('/fapi/v1/depth',{symbol:sym,limit:'100'})]);
 const bid=+tick.bidPrice,ask=+tick.askPrice,spreadBps=(ask-bid)/((ask+bid)/2)*10000;
 const depthUsd=(dep.bids||[]).reduce((a,l)=>a+(+l[0])*(+l[1]),0)+(dep.asks||[]).reduce((a,l)=>a+(+l[0])*(+l[1]),0);
 const mk={ticker:{bidPrice:bid,askPrice:ask,bidQty:+tick.bidQty,askQty:+tick.askQty},
  orderBook:{bids:(dep.bids||[]).map(l=>({price:+l[0],qty:+l[1]})),asks:(dep.asks||[]).map(l=>({price:+l[0],qty:+l[1]}))}};
 const eng=createDefaultEngine(),mosHist=[],closeHist=[];
 for(let i=0;i<raw.length;i++){const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:raw.slice(0,i+1),
  benchmarkCandles:raw.slice(0,i+1),peerCandles:{BTCUSDT:raw.slice(0,i+1)},...mk,now:raw[i].closeTime});
  const rf=(snap.formulas||[]).filter(f=>f.role==='RISK_FILTER'&&f.raw!==null&&Number.isFinite(f.normalized)).map(f=>f.normalized);
  mosHist.push(rf.length?Math.max(0,Math.min(1,(rf.reduce((a,b)=>a+b,0)/rf.length-0.5)/0.5)):0);closeHist.push(raw[i].close);}
 const start=Math.max(140,raw.length-24);
 for(let i=start;i<raw.length;i++){
  const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:raw.slice(0,i+1),benchmarkCandles:raw.slice(0,i+1),
   peerCandles:{BTCUSDT:raw.slice(0,i+1)},...mk,now:raw[i].closeTime});
  const riskRaw=snap.riskFilterStrength,comp=snap.compositeAlphaScore*(0.5+0.5*riskRaw);
  const cal=0.5+0.5*pct(mosHist.slice(-141,-1),mosHist[mosHist.length-1]);
  const rg=regime(closeHist.slice(0,-1));
  for(const [arm,h2,h3] of [['A',0,0],['B',1,0],['C',0,1],['D',1,1]]){
   const risk=h2?cal:riskRaw,dir=h3&&!rg.pass?'NEUTRAL':(comp>0?'LONG':comp<0?'SHORT':'NEUTRAL');
   rows.push({sym,arm,as_of:new Date(raw[i].closeTime).toISOString(),score:dir==='NEUTRAL'?0:+comp.toFixed(6),
    risk:+risk.toFixed(6),direction:dir,signal_ready:dir!=='NEUTRAL'&&Math.abs(comp)>=0.65&&risk>=0.60,
    spreadBps:+spreadBps.toFixed(4),depthUsd:+depthUsd.toFixed(2),spreadPass:spreadBps<=10,liquidityPass:depthUsd>=250000});
  }
 }
}
const out={generated_at:new Date().toISOString(),probe_at:new Date().toISOString(),requestCount,
 samples_per_arm:rows.length/4,signals:Object.fromEntries(['A','B','C','D'].map(a=>[a,rows.filter(r=>r.arm===a&&r.signal_ready).length])),rows};
fs.writeFileSync(path.join(DIR,'forward.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify({requestCount,samples_per_arm:out.samples_per_arm,signals:out.signals},null,2));
