#!/usr/bin/env node
/** Pre-registered H1+H4 factorial worker with atomic per-task checkpoint. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
const run=promisify(execFile);
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const BASE=(process.env.RADAR_BINANCE_PROXY_BASE||'').replace(/\/$/,'');
if(!BASE.startsWith('https://'))throw new Error('RADAR_BINANCE_PROXY_BASE required');
const W=Number(process.env.H1H4_WORKER||0),NW=Number(process.env.H1H4_WORKERS||4);
const OUT=process.env.H1H4_OUT_DIR;if(!OUT)throw new Error('H1H4_OUT_DIR required');
fs.mkdirSync(OUT,{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const {buildQuantSignal}=await import(new URL('./supabase/functions/nexus-quant-agent/signal.js',`file://${ROOT}/`).href);
const PROTOCOL='be81ee6cf3743c114607d36b2eac9a1054704ade';
const split=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),'utf8')).split;
const WINDOWS=['2025-03','2025-06','2025-09','2025-12'];
const WARMUP=140,LOOKBACK=24,HORIZON=12,FEE_SLIP=0.0006,FUNDING=0.0001/3;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const get=async(ep,p={})=>{const q=new URLSearchParams({path:ep,...p});
 let last;for(let att=0;att<4;att++){
  try{const {stdout}=await run('curl',['-sS','--fail','--max-time','20',`${BASE}?${q}`],{encoding:'utf8',maxBuffer:40*1024*1024});
   await sleep(80);return JSON.parse(stdout);}
  catch(e){last=e;await sleep(400*(att+1));}
 }
 throw last;};
const parse=raw=>raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const synthetic=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const realFrom=(ticker,depth)=>({ticker:{bidPrice:+ticker.bidPrice,askPrice:+ticker.askPrice,bidQty:+ticker.bidQty,askQty:+ticker.askQty},
 orderBook:{bids:(depth.bids||[]).map(l=>({price:+l[0],qty:+l[1]})),asks:(depth.asks||[]).map(l=>({price:+l[0],qty:+l[1]}))}});
const h1Score=s=>{
 const fs=(s.formulas||[]).filter(f=>(f.role==='SIGNAL'||f.role==='RET')&&f.raw!==null&&Number.isFinite(f.normalized));
 const ws=fs.map(f=>({w:f.weight*(f.category==='simulation_greeks_risk'&&f.role==='SIGNAL'?0.25:1),v:f.normalized}));
 const den=ws.reduce((a,b)=>a+b.w,0); if(!(den>0))return {score:0,agreement:false};
 const sc=ws.reduce((a,b)=>a+b.w*b.v,0)/den;
 const c=Object.values(s.categoryScores||{}),pos=c.filter(x=>x>0.05),neg=c.filter(x=>x<-0.05);
 const agree=(pos.length>=2&&neg.length===0)||(neg.length>=2&&pos.length===0);
 const aligned=(sc>0&&pos.length>=2)||(sc<0&&neg.length>=2);
 return {score:agree&&aligned?sc*(0.5+0.5*s.riskFilterStrength):0,agreement:agree};
};
const tasks=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string')
 .flatMap(([group,syms])=>syms.flatMap(sym=>WINDOWS.map(w=>({group,sym,window:w}))));
const mine=tasks.filter((_,i)=>i%NW===W);
const tickCache={};
for(const {group,sym,window} of mine){
 const part=path.join(OUT,`${group}:${sym}:${window}.json`);
 if(fs.existsSync(part)){console.log('SKIP',group,sym,window);continue;}
 const t0=Date.now();const bars=[];let obj;
 try{
  const kraw=parse(await get('/fapi/v1/klines',{symbol:sym,interval:'1h',limit:'300'}));
  if(kraw.length<WARMUP+1)throw new Error('INSUFFICIENT_KLINES');
  if(!tickCache[sym]){const info=await get('/fapi/v1/exchangeInfo',{symbol:sym});
   const row=(info.symbols||[]).find(x=>x.symbol===sym);
   tickCache[sym]=(row?.filters||[]).find(f=>f.filterType==='PRICE_FILTER')?.tickSize||'0.01';}
  const eng=createDefaultEngine();
  for(let i=WARMUP;i<kraw.length;i++){const m=synthetic(kraw[i-1]);
   eng.evaluateAll({symbol:sym,timeframe:'H1',candles:kraw.slice(0,i),benchmarkCandles:kraw.slice(0,i),
    peerCandles:{BTCUSDT:kraw.slice(0,i)},...m});}
  const start=Math.max(WARMUP,kraw.length-LOOKBACK);
  for(let i=start;i<kraw.length;i++){
   const bar=kraw[i],now=bar.closeTime,syn=synthetic(bar);
   let real=null,realError=null;
   try{const [t,d]=await Promise.all([get('/fapi/v1/ticker/bookTicker',{symbol:sym}),get('/fapi/v1/depth',{symbol:sym,limit:'100'})]);
    real=realFrom(t,d);}catch(e){realError=String(e.message||e).slice(0,160);}
   const arms={};
   for(const [arm,mk] of [['A',syn],['B',syn],['C',real||syn],['D',real||syn]]){
    if((arm==='C'||arm==='D')&&!real){arms[arm]={error:'REAL_MICROSTRUCTURE_UNAVAILABLE',reason:realError};continue;}
    const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:kraw.slice(0,i+1),benchmarkCandles:kraw.slice(0,i+1),
     peerCandles:{BTCUSDT:kraw.slice(0,i+1)},...mk,now});
    const sig=buildQuantSignal({snapshot:snap,candles:kraw.slice(0,i+1),ticker:mk.ticker,
     now,intervalMs:3_600_000,tickSize:tickCache[sym]});
    const risk=snap.riskFilterStrength,baseScore=snap.compositeAlphaScore*(0.5+0.5*risk);
    let score=baseScore,agreement=null;
    if(arm==='B'||arm==='D'){const h=h1Score(snap);score=h.score;agreement=h.agreement;}
    const d=dirsOf(snap),net=(i+HORIZON<kraw.length?(kraw[i+HORIZON].close-kraw[i+1].open)/kraw[i+1].open:0)
     -FEE_SLIP-FUNDING*HORIZON;
    const pass=Math.abs(score)>=0.65&&risk>=0.60;
    arms[arm]={score:+score.toFixed(6),base_score:+baseScore.toFixed(6),risk:+risk.toFixed(6),
     agreement,pass_direction:Math.abs(score)>=0.65,pass_risk:risk>=0.60,signal_ready:pass,
     direction:score>0?'LONG':score<0?'SHORT':'NEUTRAL',blockers:sig.blockers||[],
     gates:Object.fromEntries((sig.gate_reasons||[]).map(g=>[g.code,g.passed])),
     micro:snap.diagnostics?.microstructure||{},
     conflict:{pos:d.filter(x=>x>0.05).length,neg:d.filter(x=>x<-0.05).length,flat:d.filter(x=>Math.abs(x)<=0.05).length},
     net_if_signal:pass?net:null,real_micro:true};
   }
   bars.push({as_of:new Date(now).toISOString(),bars_available:i+1,arms,real_error:realError});
  }
  obj={group,sym,window,duration_ms:Date.now()-t0,bars_evaluated:bars.length,bars};
 }catch(e){obj={group,sym,window,error:String(e.message||e).slice(0,200),bars_evaluated:0,bars:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',group,sym,window,'ms',obj.duration_ms||0,obj.error||'');
}
function dirsOf(s){return (s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET')
 .map(f=>f.normalized).filter(Number.isFinite);}
