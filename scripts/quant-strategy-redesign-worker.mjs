#!/usr/bin/env node
/** RCC-1 pre-registered isolated worker: regime-conditional conjunction + Fisher + H4 hierarchy + ATR TP/SL. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const FUT=process.env.RCC_FUT_DIR,SPOT=process.env.RCC_SPOT_DIR,BD=process.env.RCC_BD_DIR,OUT=process.env.RCC_OUT_DIR;
if(!FUT||!SPOT||!BD||!OUT)throw new Error('RCC_FUT_DIR, RCC_SPOT_DIR, RCC_BD_DIR, RCC_OUT_DIR required');
fs.mkdirSync(path.join(OUT,'parts'),{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const W=Number(process.env.RCC_WORKER||0),NW=Number(process.env.RCC_WORKERS||3);
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const WARM=140,HORIZONS=[6,12,24],FEE=0.0006,FUND=0.0001/3;
const ALPHA_CATS=new Set(['return_momentum_volatility','mean_reversion_statarb']),ALPHA_ROLES=new Set(['SIGNAL','RET']);
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const z=(hist,v)=>{const n=hist.length;if(n<20)return null;const m=mean(hist);
 const sd=Math.sqrt(hist.reduce((a,b)=>a+(b-m)**2,0)/n);return sd>1e-12?(v-m)/sd:0;};
const erf=(x)=>{const t=1/(1+0.3275911*Math.abs(x)),y=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x);
 return x>=0?y:-y;};
const phi=x=>0.5*(1+erf(x/Math.SQRT2));
const checkZip=p=>{const z=p.replace('.csv','.zip'),s=z+'.CHECKSUM';
 const e=fs.readFileSync(s,'utf8').split(/\s+/)[0],a=crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex');
 if(e!==a)throw new Error('FUT_CHECKSUM_MISMATCH:'+p);};
const futCSV=(sym,m)=>{const p=path.join(FUT,`${sym}-1h-${m}.csv`);checkZip(p);
 return fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>{const q=l.split(',');
  return {openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]};});};
const spotJSON=(sym,m)=>{const o=JSON.parse(fs.readFileSync(path.join(SPOT,`${sym}-1h-${m}.json`),'utf8'));
 if(crypto.createHash('sha256').update(JSON.stringify(o.bars)).digest('hex')!==o.sha256)throw new Error('SPOT_SHA_MISMATCH:'+sym+':'+m);
 return o.bars.map(k=>({openTime:k[0],open:+k[1],high:+k[2],low:+k[3],close:+k[4],volume:+k[5],closeTime:k[6],takerBuyVolume:+k[9]}));};
const bookDepth=(sym,day,end)=>{const p=path.join(BD,`${sym}-bookDepth-${day}.csv`);if(!fs.existsSync(p))return null;
 let rec=-1,d={};for(const l of fs.readFileSync(p,'utf8').trim().split('\n').slice(1)){
  const q=l.split(','),t=Date.parse(q[0].replace(' ','T')+'Z');
  if(t<=end&&t>=rec){if(t>rec){rec=t;d={};}d[+q[1]]=+q[3];}}
 return rec<0?null:{t:rec,depth_1pct:(d[-1]||0)+(d[1]||0),depth_5pct:(d[-5]||0)+(d[5]||0)};};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
const tasks=SYMS.flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
for(const {sym,month} of tasks){
 const part=path.join(OUT,'parts',`${sym}:${month}.json`);
 if(fs.existsSync(part)){console.log('SKIP',sym,month);continue;}
 const t0=Date.now();let obj;
 try{
  const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
  const fc=futCSV(sym,month),sc=spotJSON(sym,month);
  const fp=prev?futCSV(sym,prev).slice(-WARM):[],sp=prev?spotJSON(sym,prev).slice(-WARM):[];
  if(fp.length!==sp.length||fc.length!==sc.length)throw new Error('SPOT_FUT_LENGTH_MISMATCH');
  const fut=[...fp,...fc],spot=[...sp,...sc],start=fp.length;
  for(let i=0;i<fc.length;i++)if(fc[i].openTime!==sc[i].openTime)throw new Error('SPOT_FUT_TS_MISMATCH');
  for(let i=1;i<fc.length;i++)if(fc[i].openTime!==fc[i-1].openTime+3600000)throw new Error('FUT_GAP');
  const others=SYMS.filter(s=>s!==sym),benchSym=others[0],peerSym=others[1];
  const bc=futCSV(benchSym,month),bp=prev?futCSV(benchSym,prev).slice(-WARM):[];
  const bench=[...bp,...bc],pc=futCSV(peerSym,month),pp=prev?futCSV(peerSym,prev).slice(-WARM):[];
  const peer=[...pp,...pc];
  if(bench.length!==fut.length||peer.length!==fut.length)throw new Error('BENCH_PEER_MISMATCH');
  const h4=[];for(let i=0;i+3<fut.length;i+=4){const g=fut.slice(i,i+4);
   h4.push({openTime:g[0].openTime,open:g[0].open,high:Math.max(...g.map(x=>x.high)),
    low:Math.min(...g.map(x=>x.low)),close:g[3].close,closeTime:g[3].closeTime,futIndex:i+3});}
  const h4At=new Map(h4.map((b,j)=>[b.futIndex,j]));
  const eng=createDefaultEngine(),defs=eng.listFormulas().filter(f=>ALPHA_CATS.has(f.category)&&ALPHA_ROLES.has(f.role||'SIGNAL'));
  const lastBar=new Map();for(let i=start;i<fut.length;i++)lastBar.set(dayOf(fut[i]),i);
  const slope24=fut.map((c,i)=>i>=24?Math.log(c.close/fut[i-24].close):0);
  const takerShare=spot.map(s=>s.takerBuyVolume/Math.max(s.volume,1e-12)-0.5);
  const taker24=takerShare.map((_,i)=>i>=23?mean(takerShare.slice(i-23,i+1)):0);
  const basis=fut.map((c,i)=>(c.close-spot[i].close)/spot[i].close);
  const basisChg24=basis.map((b,i)=>i>=24?b-basis[i-24]:0);
  const decisions=[],checks={alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0};
  const volHist=JSON.parse(fs.readFileSync(path.join(OUT,'vol140',`${sym}.json`),'utf8')).days;
  for(let i=0;i<fut.length;i++){
   if(i<start||lastBar.get(dayOf(fut[i]))!==i||i<WARM||i+HORIZONS[2]>=fut.length)continue;
   const c=fut[i],T=c.closeTime,day=dayOf(c);
   const align=fut[i+1].openTime===T+1&&fut[i+1].openTime-c.openTime===3600000;
   if(align)checks.alignment_ok++;else checks.alignment_fail++;
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:fut.slice(0,i+1),
    benchmarkCandles:bench.slice(0,i+1),peerCandles:{[peerSym]:peer.slice(0,i+1)},...mk(c),now:T});
   const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
   const contrib=defs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
   const ws=contrib.reduce((a,f)=>a+Math.abs(f.weight),0);
   const A0=ws>0?Math.tanh(contrib.reduce((a,f)=>a+f.weight*f.normalized,0)/ws):0;
   const closes=fut.slice(i-WARM+1,i+1).map(x=>x.close),rets=[],lvs=[];
   for(let k=1;k<closes.length;k++){rets.push(Math.log(closes[k]/closes[k-1]));lvs.push(Math.log(fut[i-WARM+k].volume/fut[i-WARM+k-1].volume));}
   const rmu=mean(rets);
   const vol140=Math.sqrt(rets.reduce((a,b)=>a+(b-rmu)**2,0)/rets.length)*Math.sqrt(24*365);
   let pk=closes[0],dd=0;for(const v of closes){pk=Math.max(pk,v);dd=Math.max(dd,(pk-v)/pk);}
   const past=volHist.filter(x=>x.day<day).slice(-365);
   const volPct=past.length>=60?past.filter(x=>x.vol140<=vol140).length/past.length:null;
   const denom=Math.abs(closes[closes.length-1]-closes[closes.length-25]);
   let pathSum=0;for(let k=closes.length-24;k<closes.length;k++)pathSum+=Math.abs(closes[k]-closes[k-1]);
   const er24=denom/Math.max(pathSum,1e-12);
   const win=arr=>arr.slice(i-WARM+1,i+1);
   const zs=z(win(slope24),slope24[i]),zt=z(win(taker24),taker24[i]),zb=z(win(basisChg24),basisChg24[i]);
   const h4j=h4At.get(i),h4ok=h4j!==undefined&&h4j>=6;
   const h4Slope=h4ok?Math.log(h4[h4j].close/h4[h4j-6].close):0;
   const regime=volPct===null?'insufficient':(er24>=0.30&&volPct>=0.25&&volPct<=0.75?'TREND':'NON_TREND');
   const agree=zs!==null&&zt!==null&&zb!==null&&Math.sign(zs)===Math.sign(zt)&&Math.sign(zs)===Math.sign(zb)
    &&Math.min(Math.abs(zs),Math.abs(zt),Math.abs(zb))>=0.5;
   const d=Math.sign(zs||0),h4Align=h4ok&&Math.sign(h4Slope)===d;
   const p=[zs,zt,zb].map(v=>Math.max(2*(1-phi(Math.abs(v||0))),1e-12));
   const F=-2*p.reduce((s,v)=>s+Math.log(v),0);
   const S_raw=(regime==='TREND'&&agree&&h4Align&&d!==0)?d*Math.tanh(Math.sqrt(F)/12):0;
   const noLeak=fut[i-WARM].closeTime<c.openTime&&fut[i+1].openTime>T&&spot[i].closeTime===T
    &&(!h4ok||h4[h4j].closeTime<=T);
   if(noLeak)checks.no_leak_ok++;else checks.no_leak_fail++;
   const bd=bookDepth(sym,day,T);
   if(bd&&bd.t>T)checks.no_leak_fail++;
   let trSum=0;for(let k=i-13;k<=i;k++)trSum+=Math.max(fut[k].high-fut[k].low,
    Math.abs(fut[k].high-fut[k-1].close),Math.abs(fut[k].low-fut[k-1].close));
   const atr14=trSum/14,entry=fut[i+1].open,dir=S_raw!==0?Math.sign(S_raw):0;
   const tp=entry+dir*2*atr14,sl=entry-dir*atr14;
   let exitPrice=fut[i+12].close,pathOutcome='CLOSE';
   if(dir!==0)for(let k=i+1;k<=i+12;k++){
    const bar=fut[k],hitSL=dir>0?bar.low<=sl:bar.high>=sl,hitTP=dir>0?bar.high>=tp:bar.low<=tp;
    if(hitSL){exitPrice=sl;pathOutcome='SL';break;}
    if(hitTP){exitPrice=tp;pathOutcome='TP';break;}}
   const horizon={};
   for(const H of HORIZONS){const raw=(fut[i+H].close-entry)/entry;
    horizon[H]={raw:+raw.toFixed(8),target_up:raw>0,hit0:(A0>0&&raw>0)||(A0<0&&raw<0)};}
   decisions.push({as_of:new Date(T).toISOString(),symbol:sym,
    alpha0:+A0.toFixed(8),S_raw:+S_raw.toFixed(8),risk_engine:+snap.riskFilterStrength.toFixed(6),
    regime,er24:+er24.toFixed(6),vol140:+vol140.toFixed(6),volPct:volPct===null?null:+volPct.toFixed(4),
    evidence:{z_slope24:zs,z_taker24:zt,z_basis24:zb,agree,h4_align:h4Align,h4_slope6:h4Slope,fisher:F},
    risk:{r_vol:+vol140.toFixed(6),r_dd:+dd.toFixed(6),r_volshock:+(z(lvs,lvs[lvs.length-1])||0).toFixed(6)},
    liquidity:bd?{depth_1pct:bd.depth_1pct,depth_5pct:bd.depth_5pct,book_time:bd.t}:null,
    payoff:{atr14:+atr14.toFixed(8),entry:+entry.toFixed(8),tp:+tp.toFixed(8),sl:+sl.toFixed(8),
     exit:+exitPrice.toFixed(8),path_outcome:pathOutcome,
     net_path:+(dir*(exitPrice-entry)/entry-FEE-FUND*12).toFixed(8)},
    horizon});
  }
  obj={sym,month,duration_ms:Date.now()-t0,checks,decisions_evaluated:decisions.length,decisions};
 }catch(e){obj={sym,month,error:String(e.message||e).slice(0,200),checks:{alignment_fail:1,no_leak_fail:1},decisions_evaluated:0,decisions:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',sym,month,'days',obj.decisions_evaluated,'ms',obj.duration_ms||0,obj.error||'');
}
