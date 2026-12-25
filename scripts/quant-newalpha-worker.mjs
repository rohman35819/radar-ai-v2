#!/usr/bin/env node
/** Point-in-time new alpha source feature worker; atomic per-(symbol,month) checkpoints. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.HORIZON_DATA_DIR,NA=process.env.NEWALPHA_DATA_DIR,OUT=process.env.NEWALPHA_OUT_DIR;
if(!DIR||!NA||!OUT)throw new Error('HORIZON_DATA_DIR, NEWALPHA_DATA_DIR, NEWALPHA_OUT_DIR required');
fs.mkdirSync(path.join(OUT,'parts'),{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const W=Number(process.env.NEWALPHA_WORKER||0),NW=Number(process.env.NEWALPHA_WORKERS||3);
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const WARM=140,H=12,FEE=0.0006,FUND=0.0001/3*H;
const ALPHA_CATS=new Set(['return_momentum_volatility','mean_reversion_statarb']),ALPHA_ROLES=new Set(['SIGNAL','RET']);
const z=(arr,v)=>{const n=arr.length;if(n<20)return null;const mu=arr.reduce((a,b)=>a+b,0)/n;
 const sd=Math.sqrt(arr.reduce((a,b)=>a+(b-mu)**2,0)/n);return sd>1e-12?(v-mu)/sd:0;};
const checkZip=p=>{const z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
 if(fs.existsSync(s)){const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
  if(e!==a)throw new Error('CHECKSUM_MISMATCH:'+p);}};
const parseFut=(sym,m)=>{const p=path.join(DIR,'klines',`${sym}-1h-${m}.csv`);if(!fs.existsSync(p))return null;checkZip(p);
 return fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
  return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};});};
const parseSpot=(sym,m)=>{const p=path.join(NA,'spot',`${sym}-1h-${m}.json`);if(!fs.existsSync(p))return null;
 const o=JSON.parse(fs.readFileSync(p,'utf8'));const txt=JSON.stringify(o.bars);
 if(crypto.createHash('sha256').update(txt).digest('hex')!==o.sha256)throw new Error('SPOT_SHA_MISMATCH:'+p);
 return o.bars.map(k=>({openTime:k[0],open:+k[1],high:+k[2],low:+k[3],close:+k[4],volume:+k[5],closeTime:k[6],
  quoteVolume:+k[7],trades:+k[8],takerBuyVolume:+k[9],takerBuyQuote:+k[10]}));};
const bookFeatures=(sym,day)=>{const p=path.join(DIR,'bookdepth',`${sym}-bookDepth-${day}.csv`);
 if(!fs.existsSync(p))return null;
 const byT=new Map();let maxT=-1;
 for(const line of fs.readFileSync(p,'utf8').trim().split('\n').slice(1)){
  const [ts,pct,depth,notional]=line.split(','),t=Date.parse(ts.replace(' ','T')+'Z'),v=+notional;
  if(!byT.has(t))byT.set(t,{});byT.get(t)[+pct]=v;if(t>maxT)maxT=t;}
 let rec=null;for(const t of byT.keys())if(t<Date.now()&&(!rec||t>rec))rec=t;
 const d=byT.get(rec);if(!d)return null;
 const bid5=d[-5]||0,ask5=d[5]||0,bid1=d[-1]||0,ask1=d[1]||0,tot=bid5+ask5;
 if(!(tot>0))return null;
 return {book_imb:+((bid5-ask5)/tot).toFixed(8),book_near:+((bid1-ask1)/Math.max(bid1+ask1,1)).toFixed(8),
  book_slope:+((bid5/Math.max(bid1,1))-(ask5/Math.max(ask1,1))).toFixed(8),book_total_notional:+tot.toFixed(2),book_time:rec};};
const aggFeatures=(sym,day,end)=>{const p=path.join(NA,'aggtrades',`${sym}:${day}.json`);if(!fs.existsSync(p))return null;
 const o=JSON.parse(fs.readFileSync(p,'utf8'));if(o.end!==end)throw new Error('AGGTRADES_END_MISMATCH:'+p);
 const tr=o.trades;if(tr.length<100)return null;
 let buyQ=0,sellQ=0,buyN=0,totalQ=0,qs=new Array(tr.length);
 for(let i=0;i<tr.length;i++){const q=+tr[i].q,qs_i=q;qs[i]=qs_i;totalQ+=qs_i;
  if(tr[i].m===false){buyQ+=qs_i;buyN++;}else sellQ+=qs_i;}
 if(!(totalQ>0))return null;
 const sorted=[...qs].sort((a,b)=>a-b),cut=sorted[Math.floor(sorted.length*0.9)];
 let lbQ=0,lsQ=0;for(const t of tr)if(+t.q>=cut){if(t.m===false)lbQ+=+t.q;else lsQ+=+t.q;}
 // VPIN-like: 10 equal-volume buckets of the 1000-trade sample, std of signed bucket imbalance.
 const buckets=Array.from({length:10},()=>({q:0,diff:0})),target=totalQ/10;let bi=0;
 for(const t of tr){const q=+t.q,s=t.m===false?1:-1;
  buckets[bi].q+=q;buckets[bi].diff+=s*q;if(buckets[bi].q>=target&&bi<9)bi++;}
 const imbalances=buckets.filter(b=>b.q>0).map(b=>b.diff/b.q);
 const mu=imbalances.reduce((a,b)=>a+b,0)/imbalances.length;
 const vpin=Math.sqrt(imbalances.reduce((a,b)=>a+(b-mu)**2,0)/imbalances.length);
 return {aggr_imb:+((buyQ-sellQ)/totalQ).toFixed(8),aggr_large:+((lbQ-lsQ)/Math.max(lbQ+lsQ,1e-12)).toFixed(8),
  aggr_cnt:+((buyN-(tr.length-buyN))/tr.length).toFixed(8),aggr_vpin:+vpin.toFixed(8),
  aggr_span_s:+((tr[tr.length-1].T-tr[0].T)/1000).toFixed(1),aggr_n:tr.length};};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const tasks=SYMS.flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
let violations=0;
for(const {sym,month} of tasks){
 const part=path.join(OUT,'parts',`${sym}:${month}.json`);
 if(fs.existsSync(part)){console.log('SKIP',sym,month);continue;}
 const t0=Date.now();let obj;
 try{
  const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
  const fc=parseFut(sym,month),sc=parseSpot(sym,month);
  if(!fc||!sc||fc.length<160||sc.length!==fc.length)throw new Error('INSUFFICIENT_OR_MISMATCHED');
  const fp=prev?parseFut(sym,prev)||[]:[],sp=prev?parseSpot(sym,prev)||[]:[];
  const pf=fp.slice(-WARM),ps=sp.slice(-WARM);
  if(pf.length!==ps.length)throw new Error('PRIOR_MISMATCH');
  for(let i=0;i<fc.length;i++)if(fc[i].openTime!==sc[i].openTime)throw new Error('SPOT_FUT_TS_MISMATCH');
  for(let i=1;i<fc.length;i++)if(fc[i].openTime!==fc[i-1].openTime+3600000)throw new Error('FUT_GAP');
  const fut=[...pf,...fc],spot=[...ps,...sc],start=pf.length;
  const eng=createDefaultEngine(),defs=eng.listFormulas().filter(f=>ALPHA_CATS.has(f.category)&&ALPHA_ROLES.has(f.role||'SIGNAL'));
  const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
  const lastBar=new Map();for(let i=start;i<fut.length;i++)lastBar.set(dayOf(fut[i]),i);
  const basis=fut.map((c,i)=>(c.close-spot[i].close)/spot[i].close);
  const takerShare=spot.map(s=>s.takerBuyVolume/Math.max(s.volume,1e-12)-0.5);
  const logVolShare=fut.map((c,i)=>Math.log(Math.max(c.volume,1e-12)/Math.max(spot[i].volume,1e-12)));
  const spotRet6=spot.map((s,i)=>i>=6?Math.log(s.close/spot[i-6].close):0);
  const futRet6=fut.map((c,i)=>i>=6?Math.log(c.close/fut[i-6].close):0);
  const div6=spotRet6.map((v,i)=>v-futRet6[i]);
  const decisions=[],checks={alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0};
  for(let i=0;i<fut.length;i++){
   if(i<start||lastBar.get(dayOf(fut[i]))!==i||i<WARM||i+H>=fut.length)continue;
   const c=fut[i],day=dayOf(c);
   const align=fut[i+1].openTime===c.closeTime+1&&fut[i+1].openTime-c.openTime===3600000;
   if(align)checks.alignment_ok++;else checks.alignment_fail++;
   const noLeak=fut[i-WARM].closeTime<c.openTime&&fut[i+1].openTime>c.closeTime&&spot[i].closeTime===c.closeTime;
   if(noLeak)checks.no_leak_ok++;else checks.no_leak_fail++;
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:fut.slice(0,i+1),
    benchmarkCandles:fut.slice(0,i+1),peerCandles:{BTCUSDT:fut.slice(0,i+1)},...mk(c),now:c.closeTime});
   const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
   const contrib=defs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
   const ws=contrib.reduce((a,f)=>a+Math.abs(f.weight),0);
   const A=ws>0?Math.tanh(contrib.reduce((a,f)=>a+f.weight*f.normalized,0)/ws):0;
   const closes=fut.slice(i-WARM+1,i+1).map(x=>x.close),rets=[],lvs=[];
   for(let k=1;k<closes.length;k++){rets.push(Math.log(closes[k]/closes[k-1]));lvs.push(Math.log(fut[i-WARM+k].volume/fut[i-WARM+k-1].volume));}
   const mu=rets.reduce((a,b)=>a+b,0)/rets.length;
   const vol=Math.sqrt(rets.reduce((a,b)=>a+(b-mu)**2,0)/rets.length)*Math.sqrt(24*365);
   let pk=closes[0],dd=0;for(const v of closes){pk=Math.max(pk,v);dd=Math.max(dd,(pk-v)/pk);}
   const win=(arr,off=0)=>arr.slice(i-WARM+1-off,i+1-off); // trailing 140 values ending at i-off
   const basisChg=basis.map((b,j)=>j>=24?b-basis[j-24]:0);
   const s1={
    basis_z:z(win(basis),basis[i]),
    basis_chg:i>=WARM+24?z(win(basisChg,24),basisChg[i]):null,
    spot_lead_z:z(win(div6),div6[i]),
    vol_share_z:z(win(logVolShare),logVolShare[i]),
   };
   const s2={
    taker_z:z(win(takerShare),takerShare[i]),
    taker6_z:z(win(takerShare),takerShare.slice(Math.max(0,i-5),i+1).reduce((a,b)=>a+b,0)/Math.min(6,i+1)),
    trade_cnt_z:z(win(spot.map(s=>Math.log(Math.max(s.trades,1)))),Math.log(Math.max(spot[i].trades,1))),
   };
   const agg=aggFeatures(sym,day,c.closeTime);
   if(agg){s2.aggr_imb=agg.aggr_imb;s2.aggr_large=agg.aggr_large;s2.aggr_cnt=agg.aggr_cnt;s2.aggr_vpin=agg.aggr_vpin;}
   const book=bookFeatures(sym,day);
   const s3=book?{book_imb:book.book_imb,book_near:book.book_near,book_slope:book.book_slope}:{};
   const risk={r_vol:+vol.toFixed(6),r_dd:+dd.toFixed(6),r_volshock:+(z(lvs,lvs[lvs.length-1])||0).toFixed(6)};
   if(agg)risk.r_vpin=agg.aggr_vpin;
   if(book){risk.r_book_imb_abs=+Math.abs(book.book_imb).toFixed(8);risk.r_book_notional=+Math.log(Math.max(book.book_total_notional,1)).toFixed(6);}
   const raw=(fut[i+H].close-fut[i+1].open)/fut[i+1].open;
   const net=(A>0?1:A<0?-1:0)*raw-FEE-FUND;
   decisions.push({as_of:new Date(c.closeTime).toISOString(),symbol:sym,timeframe:'H1',
    alpha0:+A.toFixed(8),snap_risk:+snap.riskFilterStrength.toFixed(6),
    regime:vol<0.35?'low_vol':vol>0.65?'high_vol':'mid_vol',
    target_up:raw>0,raw: +raw.toFixed(8),net0:+net.toFixed(8),hit0:(A>0&&raw>0)||(A<0&&raw<0),
    s1,s2,s3,risk,agg_meta:agg?{span_s:agg.aggr_span_s,n:agg.aggr_n}:null,
    book_meta:book?{time:book.book_time,notional:book.book_total_notional}:null});
  }
  violations+=checks.alignment_fail+checks.no_leak_fail;
  obj={sym,month,duration_ms:Date.now()-t0,checks,decisions_evaluated:decisions.length,decisions};
 }catch(e){console.error('STACK',sym,month,e.stack);obj={sym,month,error:String(e.message||e).slice(0,200),checks:{alignment_fail:1,no_leak_fail:1},decisions_evaluated:0,decisions:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',sym,month,'days',obj.decisions_evaluated,'ms',obj.duration_ms||0,obj.error||'');
}
console.log('VIOLATIONS',violations);
