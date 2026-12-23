#!/usr/bin/env node
/** H1b Phase B: leakage-free real-liquidity forward check at probe time T0. */
import { execFile } from 'node:child_process';import { promisify } from 'node:util';
import fs from 'node:fs';import path from 'node:path';
const run=promisify(execFile);
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const BASE=(process.env.RADAR_BINANCE_PROXY_BASE||'').replace(/\/$/,'');
if(!BASE.startsWith('https://'))throw new Error('RADAR_BINANCE_PROXY_BASE required');
const OUT=process.env.H1B_OUT_DIR;if(!OUT)throw new Error('H1B_OUT_DIR required');
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const split=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),'utf8')).split;
const SYMS=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string').flatMap(([g,v])=>v.map(s=>({group:g,sym:s})));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const get=async(ep,p={})=>{const q=new URLSearchParams({path:ep,...p});let last;
 for(let att=0;att<4;att++){try{
  const {stdout}=await run('curl',['-sS','--fail','--max-time','20',`${BASE}?${q}`],{encoding:'utf8',maxBuffer:40*1024*1024});
  await sleep(80);return JSON.parse(stdout);}catch(e){last=e;await sleep(400*(att+1));}}
 throw last;};
const parse=raw=>raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const WARM=140,LOOK=24;
const t0=new Date().toISOString(),eligible=[],rejected=[],rows=[],requestCount={klines:0,bookTicker:0,depth:0,exchangeInfo:0};
for(const {group,sym} of SYMS){
 let book,depth;
 try{
  requestCount.bookTicker++;requestCount.depth++;
  [book,depth]=await Promise.all([get('/fapi/v1/ticker/bookTicker',{symbol:sym}),get('/fapi/v1/depth',{symbol:sym,limit:'100'})]);
 }catch(e){rejected.push({sym,reason:'BOOK_UNAVAILABLE',detail:String(e.message||e).slice(0,120)});continue;}
 const bid=+book.bidPrice,ask=+book.askPrice,mid=(bid+ask)/2,spreadBps=(ask-bid)/mid*10000;
 const depthUsd=(depth.bids||[]).reduce((a,l)=>a+(+l[0])*(+l[1]),0)+(depth.asks||[]).reduce((a,l)=>a+(+l[0])*(+l[1]),0);
 if(!(spreadBps<=10&&depthUsd>=250000)){rejected.push({sym,reason:'LIQUIDITY_FILTER',spreadBps:+spreadBps.toFixed(4),depthUsd:+depthUsd.toFixed(2)});continue;}
 eligible.push({sym,spreadBps:+spreadBps.toFixed(4),depthUsd:+depthUsd.toFixed(2)});
 try{
  requestCount.klines++;
  const raw=parse(await get('/fapi/v1/klines',{symbol:sym,interval:'1h',limit:'300'}));
  if(raw.length<WARM+LOOK)throw new Error('INSUFFICIENT_KLINES');
  requestCount.exchangeInfo++;
  const info=await get('/fapi/v1/exchangeInfo',{symbol:sym});
  const tick=(info.symbols||[]).find(x=>x.symbol===sym)?.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize||'0.01';
  const m={ticker:{bidPrice:bid,askPrice:ask,bidQty:+book.bidQty,askQty:+book.askQty},
   orderBook:{bids:(depth.bids||[]).map(l=>({price:+l[0],qty:+l[1]})),asks:(depth.asks||[]).map(l=>({price:+l[0],qty:+l[1]}))}};
  const eng=createDefaultEngine(),catHist=[];
  for(let i=WARM;i<raw.length;i++){const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:raw.slice(0,i),
   benchmarkCandles:raw.slice(0,i),peerCandles:{BTCUSDT:raw.slice(0,i)},...m,now:raw[i-1].closeTime});
   catHist.push(Object.values(snap.categoryScores||{}));}
  const start=Math.max(WARM,raw.length-LOOK);
  for(let i=start;i<raw.length;i++){
   const now=raw[i].closeTime;
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:raw.slice(0,i+1),benchmarkCandles:raw.slice(0,i+1),
    peerCandles:{BTCUSDT:raw.slice(0,i+1)},...m,now});
   const cur=Object.values(snap.categoryScores||{}),hist=catHist.slice(-WARM);
   const stats=cur.map((_,k)=>{const arr=hist.map(h=>h[k]).filter(Number.isFinite);
    const mu=arr.reduce((a,b)=>a+b,0)/arr.length,sd=Math.max(Math.sqrt(arr.reduce((a,b)=>a+(b-mu)**2,0)/arr.length),1e-6);
    return {mu,sd,z:(cur[k]-mu)/sd};});
   const pos=stats.filter(s=>s.z>0).length,neg=stats.filter(s=>s.z<0).length;
   const dir=pos>=2?'LONG':neg>=2?'SHORT':'NEUTRAL';
   const agree=dir==='LONG'?stats.filter(s=>s.z>0):dir==='SHORT'?stats.filter(s=>s.z<0):[];
   const rawZ=agree.length?agree.reduce((a,b)=>a+b.z,0)/agree.length:0;
   const risk=snap.riskFilterStrength;
   const h1b=dir==='NEUTRAL'?0:Math.tanh(rawZ/2)*(0.5+0.5*risk)*(dir==='LONG'?1:-1);
   const composite=snap.compositeAlphaScore*(0.5+0.5*risk);
   const micro=snap.diagnostics?.microstructure||{};
   rows.push({group,sym,as_of:new Date(now).toISOString(),composite:+composite.toFixed(6),h1b:+h1b.toFixed(6),
    risk:+risk.toFixed(6),direction:dir,pass_confidence:Math.abs(h1b)>=0.65,pass_risk:risk>=0.60,
    signal_ready:Math.abs(h1b)>=0.65&&risk>=0.60,spread_pass:micro.spreadPass===true,liquidity_pass:micro.liquidityPass===true,
    spreadBps:+spreadBps.toFixed(4),depthUsd:+depthUsd.toFixed(2)});
   catHist.push(cur);
  }
 }catch(e){rejected.push({sym,reason:'EVAL_ERROR',detail:String(e.message||e).slice(0,120)});}
}
const out={generated_at:new Date().toISOString(),probe_at:t0,requestCount,
 source:'real public USD-M via allowlisted Hostless proxy',candidates:SYMS.length,
 eligible_count:eligible.length,rejected_count:rejected.length,eligible,rejected,
 samples:rows.length,signals:rows.filter(r=>r.signal_ready).length,rows};
fs.writeFileSync(path.join(OUT,'phaseb.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify({candidates:SYMS.length,eligible:eligible.length,rejected:rejected.length,
 samples:rows.length,signals:out.signals,requestCount},null,2));
