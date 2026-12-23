#!/usr/bin/env node
/** H1b Phase A worker: historical rolling z-score + majority consensus (past-only). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.H1B_DATA_DIR;if(!DIR)throw new Error('H1B_DATA_DIR required');
const OUT=process.env.H1B_OUT_DIR;if(!OUT)throw new Error('H1B_OUT_DIR required');
fs.mkdirSync(OUT,{recursive:true});
const W=Number(process.env.H1B_WORKER||0),NW=Number(process.env.H1B_WORKERS||4);
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const split=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),'utf8')).split;
const WINDOWS=['2025-03','2025-06','2025-09','2025-12'];
const WARM=140,LOOK=24,HORIZON=12,FEE_SLIP=0.0006,FUNDING=0.0001/3;
const load=(sym,m)=>{
 const zip=path.join(DIR,`${sym}-1h-${m}.zip`),csv=path.join(DIR,`${sym}-1h-${m}.csv`),sum=zip+'.CHECKSUM';
 if(!fs.existsSync(csv))return null;
 if(fs.existsSync(sum)){const e=fs.readFileSync(sum,'utf8').split(/\s+/)[0];
  const a=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+sym+':'+m);}
 return fs.readFileSync(csv,'utf8').trim().split('\n').slice(1).map(l=>{const p=l.split(',');
  return {openTime:+p[0],open:+p[1],high:+p[2],low:+p[3],close:+p[4],volume:+p[5],closeTime:+p[6]};}).filter(c=>c.closeTime<Date.now());
};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const tasks=Object.entries(split).filter(([k,v])=>Array.isArray(v)&&typeof v[0]==='string')
 .flatMap(([group,syms])=>syms.flatMap(sym=>WINDOWS.map(w=>({group,sym,window:w}))));
const mine=tasks.filter((_,i)=>i%NW===W);
for(const {group,sym,window} of mine){
 const part=path.join(OUT,`${group}:${sym}:${window}.json`);
 if(fs.existsSync(part)){console.log('SKIP',group,sym,window);continue;}
 const t0=Date.now();let obj;
 try{
  const all=load(sym,window);if(!all||all.length<WARM+LOOK+HORIZON+1)throw new Error('INSUFFICIENT_CANDLES');
  const use=all.slice(-(WARM+LOOK+HORIZON+1)),cut=use.length-HORIZON;
  const eng=createDefaultEngine(),catHist=[];
  for(let i=0;i<WARM;i++){const m=mk(use[i]);
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:use.slice(0,i+1),benchmarkCandles:use.slice(0,i+1),
    peerCandles:{BTCUSDT:use.slice(0,i+1)},...m,now:use[i].closeTime});
   catHist.push(Object.values(snap.categoryScores||{}));}
  const bars=[];
  for(let i=WARM;i<cut;i++){
   const m=mk(use[i]),now=use[i].closeTime;
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:use.slice(0,i+1),benchmarkCandles:use.slice(0,i+1),
    peerCandles:{BTCUSDT:use.slice(0,i+1)},...m,now});
   const cur=Object.values(snap.categoryScores||{});
   const hist=catHist.slice(-WARM);
   const stats=cur.map((_,k)=>{const arr=hist.map(h=>h[k]).filter(Number.isFinite);
    const mu=arr.reduce((a,b)=>a+b,0)/arr.length;
    const sd=Math.sqrt(arr.reduce((a,b)=>a+(b-mu)**2,0)/arr.length);return {mu,sd:Math.max(sd,1e-6),z:(cur[k]-mu)/Math.max(sd,1e-6)};});
   const pos=stats.filter(s=>s.z>0).length,neg=stats.filter(s=>s.z<0).length;
   const dir=pos>=2?'LONG':neg>=2?'SHORT':'NEUTRAL';
   const agree=dir==='LONG'?stats.filter(s=>s.z>0):dir==='SHORT'?stats.filter(s=>s.z<0):[];
   const rawZ=agree.length?agree.reduce((a,b)=>a+b.z,0)/agree.length:0;
   const risk=snap.riskFilterStrength;
   const h1b=dir==='NEUTRAL'?0:Math.tanh(rawZ/2)*(0.5+0.5*risk)*(dir==='LONG'?1:-1);
   const composite=snap.compositeAlphaScore*(0.5+0.5*risk);
   const ret=(use[i+HORIZON].close-use[i+1].open)/use[i+1].open;
   const d=(snap.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET').map(f=>f.normalized).filter(Number.isFinite);
   bars.push({as_of:new Date(now).toISOString(),composite:+composite.toFixed(6),h1b:+h1b.toFixed(6),
    raw_z:+rawZ.toFixed(6),risk:+risk.toFixed(6),direction:dir,
    pass_confidence:Math.abs(h1b)>=0.65,pass_risk:risk>=0.60,signal_ready:Math.abs(h1b)>=0.65&&risk>=0.60,
    cat_z:stats.map(s=>+s.z.toFixed(4)),cat_pos:pos,cat_neg:neg,
    conflict:{pos:d.filter(x=>x>0.05).length,neg:d.filter(x=>x<-0.05).length,flat:d.filter(x=>Math.abs(x)<=0.05).length},
    net:Math.abs(h1b)>=0.65&&risk>=0.60?((h1b>0?1:-1)*ret-FEE_SLIP-FUNDING*HORIZON):null});
   catHist.push(cur);
  }
  obj={group,sym,window,duration_ms:Date.now()-t0,bars_evaluated:bars.length,bars};
 }catch(e){obj={group,sym,window,error:String(e.message||e).slice(0,200),bars_evaluated:0,bars:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',group,sym,window,'ms',obj.duration_ms||0,obj.error||'');
}
