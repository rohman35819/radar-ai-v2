#!/usr/bin/env node
/** H2+H3 worker: one symbol × one month, point-in-time only, atomic checkpoint. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.H2H3_DATA_DIR;const OUT=process.env.H2H3_OUT_DIR;
if(!DIR||!OUT)throw new Error('H2H3_DATA_DIR and H2H3_OUT_DIR required');
fs.mkdirSync(OUT,{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const W=Number(process.env.H2H3_WORKER||0),NW=Number(process.env.H2H3_WORKERS||3);
const MONTHS=[];for(const y of [2024,2025,2026])for(const m of range(1,12)){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${m.toString().padStart(2,'0')}`);}
function range(a,b){const o=[];for(let i=a;i<=b;i++)o.push(i);return o;}
const SYMBOL_MONTHS=SYMS.flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
const WARM=140,HORIZON=12,FEE_SLIP=0.0006,FUNDING=0.0001/3;
const parseZip=(sym,m)=>{
 const p=path.join(DIR,'klines',`${sym}-1h-${m}.csv`),z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
 if(!fs.existsSync(p))return null;
 if(fs.existsSync(s)){const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
  if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+sym+':'+m);}
 return fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
  return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};})
  .filter(c=>c.closeTime<Date.now());
};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const pct=(a,v)=>a.length?a.filter(x=>x<=v).length/a.length:0;
const regime=(closes)=>{
 const w=closes.slice(-WARM);if(w.length<WARM)return {pass:false,vol:null,slope_z:null};
 const rets=[];for(let i=1;i<w.length;i++)rets.push(Math.log(w[i]/w[i-1]));
 const mu=rets.reduce((a,b)=>a+b,0)/rets.length;
 const vol=Math.sqrt(rets.reduce((a,b)=>a+(b-mu)**2,0)/rets.length)*Math.sqrt(24*365);
 const xs=Array.from({length:w.length},(_,i)=>i),xm=(w.length-1)/2,ym=w.reduce((a,b)=>a+b,0)/w.length;
 let num=0,den=0;for(let i=0;i<w.length;i++){num+=(xs[i]-xm)*(w[i]-ym);den+=(xs[i]-xm)**2;}
 const slope=den>0?num/den:0,sd=Math.sqrt(w.reduce((a,b)=>a+(b-ym)**2,0)/w.length)||1e-9;
 const slope_z=slope*w.length/sd;
 return {pass:vol>=0.20&&vol<=1.00&&Math.abs(slope_z)>=0.5,vol:+vol.toFixed(6),slope_z:+slope_z.toFixed(6)};
};
for(const {sym,month} of SYMBOL_MONTHS){
 const part=path.join(OUT,`${sym}:${month}.json`);
 if(fs.existsSync(part)){console.log('SKIP',sym,month);continue;}
 const t0=Date.now();let obj;
 try{
  const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
  const cur=parseZip(sym,month);if(!cur||cur.length<160)throw new Error('INSUFFICIENT_CANDLES');
  const prior=prev?(parseZip(sym,prev)||[]).slice(-WARM):[];
  const series=[...prior,...cur];const start=prior.length;
  const eng=createDefaultEngine(),mosHist=[],closeHist=[],decisions=[];
  const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
  const lastBarOfDay=new Map();for(let i=start;i<series.length;i++)lastBarOfDay.set(dayOf(series[i]),i);
  for(let i=0;i<series.length;i++){
   const c=series[i],m=mk(c),snap=eng.evaluateAll({symbol:sym,timeframe:'H1',
    candles:series.slice(0,i+1),benchmarkCandles:series.slice(0,i+1),peerCandles:{BTCUSDT:series.slice(0,i+1)},
    ...m,now:c.closeTime});
   const rf=(snap.formulas||[]).filter(f=>f.role==='RISK_FILTER'&&f.raw!==null&&Number.isFinite(f.normalized)).map(f=>f.normalized);
   const mos=rf.length?Math.max(0,Math.min(1,(rf.reduce((a,b)=>a+b,0)/rf.length-0.5)/0.5)):0;
   mosHist.push(mos);closeHist.push(c.close);
   if(i<start)continue;
   const di=lastBarOfDay.get(dayOf(c));if(di!==i||i<WARM||i+HORIZON>=series.length)continue;
   const riskRaw=snap.riskFilterStrength,comp=snap.compositeAlphaScore*(0.5+0.5*riskRaw);
   const mosTrail=mosHist.slice(-WARM),cal=0.5+0.5*pct(mosTrail.slice(0,-1),mos);
   const rgReg=regime(closeHist.slice(0,-1));
   const ret=(series[i+HORIZON].close-series[i+1].open)/series[i+1].open;
   const spread_bps=(c.high-c.low)/c.close*10000;
   const liq_proxy=median(series.slice(Math.max(0,i-20),i).map(x=>x.close*x.volume));
   const arms={};
   for(const [arm,useH2,useH3] of [['A',false,false],['B',true,false],['C',false,true],['D',true,true]]){
    const risk=useH2?cal:riskRaw,dir=useH3&&!rgReg.pass?'NEUTRAL':(comp>0?'LONG':comp<0?'SHORT':'NEUTRAL');
    const score=dir==='NEUTRAL'?0:comp,ready=dir!=='NEUTRAL'&&Math.abs(score)>=0.65&&risk>=0.60;
    arms[arm]={score:+score.toFixed(6),risk:+risk.toFixed(6),direction:dir,
     pass_confidence:Math.abs(score)>=0.65,pass_risk:risk>=0.60,signal_ready:ready,
     net:ready?((score>0?1:-1)*ret-FEE_SLIP-FUNDING*HORIZON):null};
   }
   decisions.push({as_of:new Date(c.closeTime).toISOString(),symbol:sym,timeframe:'H1',
    spread_proxy_bps:+spread_bps.toFixed(4),liquidity_proxy_usd:+liq_proxy.toFixed(2),
    regime_vol:rgReg.vol,regime_slope_z:rgReg.slope_z,regime_pass:rgReg.pass,arms});
  }
  obj={sym,month,duration_ms:Date.now()-t0,decisions_evaluated:decisions.length,decisions};
 }catch(e){obj={sym,month,error:String(e.message||e).slice(0,200),decisions_evaluated:0,decisions:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',sym,month,'days',obj.decisions_evaluated,'ms',obj.duration_ms||0,obj.error||'');
}
