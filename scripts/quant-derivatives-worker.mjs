#!/usr/bin/env node
/** DPFA-1 point-in-time worker: official funding/metrics/premium/bookTicker + 58-formula baseline. */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.DERIV_DATA_DIR,OUT=process.env.DERIV_OUT_DIR;
const BD=process.env.BOOKDEPTH_DATA_DIR||path.resolve(DIR,'..','newalpha','bookdepth');
if(!DIR||!OUT)throw new Error('DERIV_DATA_DIR and DERIV_OUT_DIR required');
fs.mkdirSync(path.join(OUT,'parts'),{recursive:true});
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT'];
const W=Number(process.env.DPFA_WORKER||0),NW=Number(process.env.DPFA_WORKERS||3);
const MONTHS=[];for(const y of [2024,2025,2026])for(let m=1;m<=12;m++){
 if(y===2026&&m>11)continue;MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const WARM=140,HORIZONS=[6,12,24],FEE=0.0006,FUND=0.0001/3;
const ALPHA_CATS=new Set(['return_momentum_volatility','mean_reversion_statarb']),ALPHA_ROLES=new Set(['SIGNAL','RET']);
const DERIV_IDS=['funding_rate_raw_signal','funding_rate_zscore_signal','open_interest_delta_signal',
 'oi_volume_ratio_signal','long_short_account_ratio_signal'];
const readCSV=p=>fs.readFileSync(p,'utf8').trim().split('\n').slice(1).map(l=>l.split(','));
const verifyChecksum=(kind,name)=>{const zip=path.join(DIR,kind,name+'.zip'),cs=zip+'.CHECKSUM';
 if(!fs.existsSync(zip)||!fs.existsSync(cs))throw new Error('MISSING_ARCHIVE:'+kind+':'+name);
 const official=fs.readFileSync(cs,'utf8').trim().split(/\s+/)[0];
 const local=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
 if(official!==local)throw new Error('CHECKSUM_MISMATCH:'+kind+':'+name);};
const klines=(sym,m)=>{verifyChecksum('klines',`${sym}-1h-${m}`);
 return readCSV(path.join(DIR,'klines',`${sym}-1h-${m}.csv`)).map(q=>({
  openTime:+q[0],open:+q[1],high:+q[2],low:+q[3],close:+q[4],volume:+q[5],closeTime:+q[6]}));};
const premium=(sym,m)=>{verifyChecksum('premiumIndex',`${sym}-premiumIndex-1h-${m}`);
 return readCSV(path.join(DIR,'premiumIndex',`${sym}-premiumIndex-1h-${m}.csv`)).map(q=>({
  openTime:+q[0],close:+q[4],closeTime:+q[6]}));};
const funding=(sym,m)=>{verifyChecksum('fundingRate',`${sym}-fundingRate-${m}`);
 return readCSV(path.join(DIR,'fundingRate',`${sym}-fundingRate-${m}.csv`)).map(q=>({
  t:+q[0],hours:+q[1],rate:+q[2]})).filter(x=>Number.isFinite(x.rate));};
const metrics=(sym,day)=>{const name=`${sym}-metrics-${day}`;verifyChecksum('metrics',name);
 return readCSV(path.join(DIR,'metrics',name+'.csv')).map(q=>({
  t:Date.parse(q[0].replace(' ','T')+'Z'),oi:+q[2],oiValue:+q[3],
  toptrader:+q[5],account:+q[6],takerLS:+q[7]}));};
const bookDepth=(sym,day,end)=>{const p=path.join(BD,`${sym}-bookDepth-${day}.csv`);
 if(!fs.existsSync(p))return null;
 let rec=-1,levels={};
 const lines=fs.readFileSync(p,'utf8').trim().split('\n').slice(1);
 for(const l of lines){const q=l.split(','),t=Date.parse(q[0].replace(' ','T')+'Z'),pct=+q[1];
  if(t<=end&&t>=rec){if(t>rec){rec=t;levels={};}levels[pct]={depth:+q[2],notional:+q[3]};}}
 return rec<0?null:{t:rec,bid1:levels[-1]?.notional||0,ask1:levels[1]?.notional||0,
  bid5:levels[-5]?.notional||0,ask5:levels[5]?.notional||0};};
const daysOfMonth=m=>{const [y,mo]=m.split('-').map(Number),n=new Date(Date.UTC(y,mo,0)).getUTCDate();
 return Array.from({length:n},(_,i)=>`${m}-${String(i+1).padStart(2,'0')}`);};
const z=(hist,v)=>{if(hist.length<20)return null;const mu=hist.reduce((a,b)=>a+b,0)/hist.length;
 const sd=Math.sqrt(hist.reduce((a,b)=>a+(b-mu)**2,0)/hist.length);return sd>1e-12?(v-mu)/sd:0;};
const lastLE=(arr,t,key='t')=>{let lo=0,hi=arr.length-1,ans=-1;
 while(lo<=hi){const mid=(lo+hi)>>1;if(arr[mid][key]<=t){ans=mid;lo=mid+1;}else hi=mid-1;}
 return ans;};
const mk=c=>({ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
 orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
  asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))}});
const tasks=SYMS.flatMap(s=>MONTHS.map(m=>({sym:s,month:m}))).filter((_,i)=>i%NW===W);
for(const {sym,month} of tasks){
 const part=path.join(OUT,'parts',`${sym}:${month}.json`);
 if(fs.existsSync(part)){console.log('SKIP',sym,month);continue;}
 const t0=Date.now();let obj;
 try{
  const idx=MONTHS.indexOf(month),prev=idx>0?MONTHS[idx-1]:null;
  const fc=klines(sym,month),fp=prev?klines(sym,prev).slice(-WARM):[];
  const fut=[...fp,...fc],start=fp.length;
  // External benchmark/peer (PR #416): never self-benchmark/self-peer.
  const others=SYMS.filter(s=>s!==sym);
  const benchSym=others[0],peerSym=others[1];
  const bc=klines(benchSym,month),bp=prev?klines(benchSym,prev).slice(-WARM):[];
  const bench=[...bp,...bc];
  const pc=klines(peerSym,month),pp=prev?klines(peerSym,prev).slice(-WARM):[];
  const peer=[...pp,...pc];
  const prem=[...(prev?premium(sym,prev).slice(-WARM):[]),...premium(sym,month)];
  const premByTime=new Map(prem.map(x=>[x.openTime,x.close]));
  if(bench.length!==fut.length||peer.length!==fut.length)
   throw new Error('SERIES_LENGTH_MISMATCH');
  for(let i=1;i<fc.length;i++)if(fc[i].openTime!==fc[i-1].openTime+3600000)throw new Error('KLINE_GAP');
  const fund=[...(prev?funding(sym,prev):[]),...funding(sym,month)].sort((a,b)=>a.t-b.t);
  const days=daysOfMonth(month);
  const met=days.flatMap(day=>metrics(sym,day)).sort((a,b)=>a.t-b.t);
  // Hourly-resampled metrics for trailing-window z-scores (288 hourly points = 12 days).
  const hourly=[];let curH=-1,acc=null;
  for(const m of met){const h=Math.floor(m.t/3600000);
   if(h!==curH){if(acc)hourly.push(acc);curH=h;acc={t:m.t,oi:m.oi,oiValue:m.oiValue,toptrader:m.toptrader,account:m.account,takerLS:m.takerLS,n:1};}
   else{acc.t=m.t;acc.oi=m.oi;acc.oiValue=m.oiValue;acc.toptrader=m.toptrader;acc.account=m.account;acc.takerLS=m.takerLS;acc.n++;}}
  if(acc)hourly.push(acc);
  const bdCache=new Map();
  const bdFor=(day,end)=>{const key=day+':'+end;if(!bdCache.has(key))bdCache.set(key,bookDepth(sym,day,end));return bdCache.get(key);};
  const eng=createDefaultEngine(),defs=eng.listFormulas().filter(f=>ALPHA_CATS.has(f.category)&&ALPHA_ROLES.has(f.role||'SIGNAL'));
  const dayOf=c=>new Date(c.closeTime).toISOString().slice(0,10);
  const lastBar=new Map();for(let i=start;i<fut.length;i++)lastBar.set(dayOf(fut[i]),i);
  const decisions=[],checks={alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0,deriv_future_fail:0};
  for(let i=0;i<fut.length;i++){
   if(i<start||lastBar.get(dayOf(fut[i]))!==i||i<WARM||i+HORIZONS[2]>=fut.length)continue;
   const c=fut[i],T=c.closeTime;
   const align=fut[i+1].openTime===T+1&&fut[i+1].openTime-c.openTime===3600000;
   if(align)checks.alignment_ok++;else checks.alignment_fail++;
   // D4 declared registry formulas with real historical derivatives (single evaluateAll pass)
   const fi=lastLE(fund,T),mi=lastLE(met,T),hi=lastLE(hourly,T);
   const deriv={
    fundingRates:fund.slice(Math.max(0,fi-99),fi+1).map(x=>({timestamp:x.t,rate:x.rate})),
    openInterest:hourly.slice(Math.max(0,hi-99),hi+1).map(x=>({timestamp:x.t,value:x.oi})),
    longShortRatios:hourly.slice(Math.max(0,hi-99),hi+1).map(x=>({timestamp:x.t,ratio:x.account})),
    updatedAt:T};
   const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:fut.slice(0,i+1),
    benchmarkCandles:bench.slice(0,i+1),peerCandles:{[peerSym]:peer.slice(0,i+1)},...mk(c),
    derivatives:deriv,now:T});
   const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
   const contrib=defs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
   const ws=contrib.reduce((a,f)=>a+Math.abs(f.weight),0);
   const A=ws>0?Math.tanh(contrib.reduce((a,f)=>a+f.weight*f.normalized,0)/ws):0;
   const closes=fut.slice(i-WARM+1,i+1).map(x=>x.close),rets=[],lvs=[];
   for(let k=1;k<closes.length;k++){rets.push(Math.log(closes[k]/closes[k-1]));lvs.push(Math.log(fut[i-WARM+k].volume/fut[i-WARM+k-1].volume));}
   const mu=rets.reduce((a,b)=>a+b,0)/rets.length;
   const vol=Math.sqrt(rets.reduce((a,b)=>a+(b-mu)**2,0)/rets.length)*Math.sqrt(24*365);
   let pk=closes[0],dd=0;for(const v of closes){pk=Math.max(pk,v);dd=Math.max(dd,(pk-v)/pk);}
   // D1 funding (past-only, <= T)
   const fundHist=fund.slice(Math.max(0,fi-20),fi+1).map(x=>x.rate);
   const funding_z=fi>=20?z(fundHist,fund[fi].rate):null;
   const funding_chg=(fi>=23&&fund[fi-3])?z(fund.slice(Math.max(0,fi-23),fi-2).map((x,j,arr)=>j>=3?x.rate-arr[j-3].rate:0),fund[fi].rate-fund[fi-3].rate):null;
   // D2 metrics (past-only, <= T)
   const mi24=lastLE(met,T-86400000);
   const hourlySlice=hourly.slice(Math.max(0,hi-287),hi+1);
   const oiDelta=mi>=0&&mi24>=0&&met[mi24].oi>0?Math.log(met[mi].oi/met[mi24].oi):null;
   const oiValDelta=mi>=0&&mi24>=0&&met[mi24].oiValue>0?Math.log(met[mi].oiValue/met[mi24].oiValue):null;
   const oiHist=[];for(let j=24;j<hourlySlice.length;j++)if(hourlySlice[j-24].oi>0)oiHist.push(Math.log(hourlySlice[j].oi/hourlySlice[j-24].oi));
   const oiValHist=[];for(let j=24;j<hourlySlice.length;j++)if(hourlySlice[j-24].oiValue>0)oiValHist.push(Math.log(hourlySlice[j].oiValue/hourlySlice[j-24].oiValue));
   const divHist=hourlySlice.map(x=>x.toptrader-x.account);
   const d={
    funding_z,funding_chg,
    oi_delta_z:oiDelta!==null&&oiHist.length>=24?z(oiHist,oiDelta):null,
    oi_value_chg_z:oiValDelta!==null&&oiValHist.length>=24?z(oiValHist,oiValDelta):null,
    toptrader_ls_z:mi>=0?z(hourlySlice.map(x=>x.toptrader),met[mi].toptrader):null,
    acct_ls_z:mi>=0?z(hourlySlice.map(x=>x.account),met[mi].account):null,
    taker_ls_z:mi>=0?z(hourlySlice.map(x=>x.takerLS),met[mi].takerLS):null,
    smart_retail_div_z:mi>=0?z(divHist,met[mi].toptrader-met[mi].account):null,
    premium_z:(()=>{const hist=[];for(let j=Math.max(0,i-WARM+1);j<=i;j++){
      const v=premByTime.get(fut[j].openTime);if(v!==undefined&&Number.isFinite(v))hist.push(v);}
      const cur=premByTime.get(c.openTime);return cur!==undefined&&hist.length>=20?z(hist,cur):null;})(),
   };
   const pi=lastLE(prem,T,'closeTime');
   const derivOk=fi>=0&&fund[fi].t<=T&&mi>=0&&met[mi].t<=T&&pi>=0&&prem[pi].closeTime<=T;
   if(derivOk&&fut[i-WARM].closeTime<c.openTime&&fut[i+1].openTime>T)checks.no_leak_ok++;
   else{checks.no_leak_fail++;if(!derivOk)checks.deriv_future_fail++;}
   const dvals={};for(const id of DERIV_IDS){const f=byId.get(id);dvals[id]=f&&f.raw!==null&&Number.isFinite(f.normalized)?+f.normalized.toFixed(8):null;}
   const b=bdFor(dayOf(c),T);
   if(b&&b.t>T)checks.deriv_future_fail++;
   const depth1=b?+(b.bid1+b.ask1).toFixed(2):null;
   const depth5=b?+(b.bid5+b.ask5).toFixed(2):null;
   const horizon={};
   for(const H of HORIZONS){const raw=(fut[i+H].close-fut[i+1].open)/fut[i+1].open;
    horizon[H]={raw:+raw.toFixed(8),target_up:raw>0,hit0:(A>0&&raw>0)||(A<0&&raw<0),
     net:(A>0?1:A<0?-1:0)*raw-FEE-FUND*H};}
   decisions.push({as_of:new Date(T).toISOString(),symbol:sym,alpha0:+A.toFixed(8),
    snap_risk:+snap.riskFilterStrength.toFixed(6),
    regime:vol<0.35?'low_vol':vol>0.65?'high_vol':'mid_vol',
    risk:{r_vol:+vol.toFixed(6),r_dd:+dd.toFixed(6),r_volshock:+(z(lvs,lvs[lvs.length-1])||0).toFixed(6)},
    d,declared:dvals,horizon,
    liquidity:{depth_1pct_usd:depth1,depth_5pct_usd:depth5,book_time:b?b.t:null}});
  }
  obj={sym,month,duration_ms:Date.now()-t0,checks,decisions_evaluated:decisions.length,decisions};
 }catch(e){obj={sym,month,error:String(e.message||e).slice(0,200),checks:{alignment_fail:1,no_leak_fail:1,deriv_future_fail:1},decisions_evaluated:0,decisions:[]};}
 fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
 console.log('DONE',sym,month,'days',obj.decisions_evaluated,'ms',obj.duration_ms||0,obj.error||'');
}
