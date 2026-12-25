#!/usr/bin/env node
/** S4: supply real spot aggTrades to the 8 already-declared trade-dependent registry formulas. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const NA=process.env.NEWALPHA_DATA_DIR,OUT=process.env.NEWALPHA_OUT_DIR;
if(!NA||!OUT)throw new Error('NEWALPHA_DATA_DIR and NEWALPHA_OUT_DIR required');
fs.mkdirSync(path.join(OUT,'s4parts'),{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const inv=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/alpha-source-inventory-20261225.json'),'utf8'));
const tradeIds=inv.formulas.filter(f=>f.channels.includes('trades_aggTrade')).map(f=>f.id);
const eng=createDefaultEngine();
const files=fs.readdirSync(path.join(OUT,'parts')).filter(f=>f.endsWith('.json')).sort();
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
// Reconstruct closed candle series from decision checkpoints is not possible; load raw futures klines.
const DIR=process.env.HORIZON_DATA_DIR;
if(!DIR)throw new Error('HORIZON_DATA_DIR required');
const WARM=140;
const parseFut=(sym,m)=>fs.readFileSync(path.join(DIR,'klines',`${sym}-1h-${m}.csv`),'utf8').trim().split('\n').slice(1)
 .map(l=>{const q=l.split(',');return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};});
const MONTHS=[];for(const y of [2025,2026])for(let m=1;m<=12;m++){if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const W=Number(process.env.S4_WORKER||0),NW=Number(process.env.S4_WORKERS||3);
const tasks=['BTCUSDT','ETHUSDT','SOLUSDT'].flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
for(const {sym,month} of tasks){
 const part=path.join(OUT,'s4parts',`${sym}:${month}.json`);
 if(fs.existsSync(part))continue;
 const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
 const fc=parseFut(sym,month),pf=prev?parseFut(sym,prev).slice(-WARM):[];
 const fut=[...pf,...fc],start=pf.length;
 const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
 const lastBar=new Map();for(let i=start;i<fut.length;i++)lastBar.set(dayOf(fut[i]),i);
 const rows=[];
 try{
  for(let i=start;i<fut.length;i++){
   if(lastBar.get(dayOf(fut[i]))!==i||i<WARM||i+12>=fut.length)continue;
   const c=fut[i],day=dayOf(c),ap=path.join(NA,'aggtrades',`${sym}:${day}.json`);
   if(!fs.existsSync(ap))continue;
   const agg=JSON.parse(fs.readFileSync(ap,'utf8'));
   if(agg.end!==c.closeTime)continue;
   const trades=agg.trades.map(t=>({id:t.a,timestamp:t.T,price:+t.p,quantity:+t.q,isBuyerMaker:t.m}));
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:fut.slice(0,i+1),
    benchmarkCandles:fut.slice(0,i+1),peerCandles:{BTCUSDT:fut.slice(0,i+1)},...mk(c),trades,
    now:c.closeTime});
   const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
   const vals={};for(const id of tradeIds){const f=byId.get(id);vals[id]=f&&f.raw!==null&&Number.isFinite(f.normalized)?+f.normalized.toFixed(8):null;}
   rows.push({as_of:new Date(c.closeTime).toISOString(),symbol:sym,day,
    target_up:fut[i+12].close>fut[i+1].open,values:vals});
  }
  fs.writeFileSync(part+'.tmp',JSON.stringify({sym,month,tradeIds,rows}));fs.renameSync(part+'.tmp',part);
  console.log('S4DONE',sym,month,rows.length);
 }catch(e){console.error('S4FAIL',sym,month,e.message);}
}
