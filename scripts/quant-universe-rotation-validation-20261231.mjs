#!/usr/bin/env node
/** Bounded real-public validation of rotating multi-symbol universe -> ICT -> unchanged Quant gate. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const BASE=(process.env.RADAR_BINANCE_PROXY_BASE||'').replace(/\/+$/,'');
if(!BASE.startsWith('https://'))throw new Error('RADAR_BINANCE_PROXY_BASE is required (https)');
const {resolveFuturesSource,futuresUrl}=await import(new URL('./supabase/functions/nexus-quant-agent/quant/futures-source.mts',`file://${ROOT}/`).href);
const {createDefaultEngine,TIMEFRAME_META}=await import(new URL('./supabase/functions/nexus-quant-agent/quant/quantEngine.ts',`file://${ROOT}/`).href);
const {detectIctSetup,ICT_TIMEFRAMES,parseBinanceKlines}=await import(new URL('./supabase/functions/nexus-quant-agent/ict.js',`file://${ROOT}/`).href);
const {selectUsdmPerpetualUniverse}=await import(new URL('./supabase/functions/nexus-quant-agent/universe.js',`file://${ROOT}/`).href);
const {buildQuantSignal}=await import(new URL('./supabase/functions/nexus-quant-agent/signal.js',`file://${ROOT}/`).href);
const source=resolveFuturesSource({RADAR_BINANCE_FUTURES_BASE:BASE,RADAR_BINANCE_FUTURES_MODE:'proxy'});
const get=async(endpoint,params={})=>{const r=await fetch(futuresUrl(source,endpoint,params),{signal:AbortSignal.timeout(15000),headers:{accept:'application/json'}});
 if(!r.ok)throw new Error('HTTP_'+r.status+':'+endpoint+':'+(params.symbol||''));return r.json();};
const exInfo=await get('/fapi/v1/exchangeInfo',{symbol:'BTCUSDT'});
const eligible=(exInfo.symbols||[]).filter(s=>s.status==='TRADING'&&s.contractType==='PERPETUAL'&&s.quoteAsset==='USDT'&&s.marginAsset==='USDT'&&/^[A-Z0-9]{2,15}USDT$/.test(String(s.symbol||''))).map(s=>s.symbol);
const SLICE=25,offset=0,start=offset%eligible.length;
const slice=Array.from({length:Math.min(SLICE,eligible.length)},(_,i)=>eligible[(start+i)%eligible.length]);
const tickers=[],tickerErrors=[];
for(let i=0;i<slice.length;i+=5){
 const batch=slice.slice(i,i+5);
 const rows=await Promise.all(batch.map(async sym=>{try{return await get('/fapi/v1/ticker/24hr',{symbol:sym});}
  catch(e){tickerErrors.push({symbol:sym,error:String(e.message||e).slice(0,80)});return null;}}));
 for(const r of rows)if(r&&!Array.isArray(r))tickers.push(r);
}
const candidates=selectUsdmPerpetualUniverse({exchangeInfo:exInfo,tickers,maxSymbols:5,offset:0,minQuoteVolumeUsd:5000000})
 .map((c,i)=>({...c,rank:i+1}));
const ictResults=[],quantResults=[];
const TFS=['M5','M15','H1','H4','D1'];
for(const cand of candidates)for(const tf of TFS){
 const interval=TIMEFRAME_META[tf].binanceInterval;
 try{const raw=await get('/fapi/v1/klines',{symbol:cand.symbol,interval,limit:'120'});
  const candles=parseBinanceKlines(raw).filter(c=>c.closeTime<Date.now());
  const res=detectIctSetup({candles,timeframe:tf,now:Date.now()});
  ictResults.push({symbol:cand.symbol,timeframe:tf,status:res.status,bias:res.bias,score:res.confluenceScore});
 }catch(e){ictResults.push({symbol:cand.symbol,timeframe:tf,status:'ERROR',error:String(e.message||e).slice(0,100)});}
}
const ready=ictResults.filter(x=>x.status==='SIGNAL_READY');
const fetchKlines=(sym,interval,limit=300)=>get('/fapi/v1/klines',{symbol:sym,interval,limit}).then(parseBinanceKlines)
 .then(cs=>cs.filter(c=>c.closeTime<Date.now()).map(c=>({openTime:c.openTime,open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume})));
for(const item of ready.slice(0,10)){
 const tf=item.timeframe,interval=TIMEFRAME_META[tf].binanceInterval;
 try{
  const [candles,tickerRaw,depthRaw]=await Promise.all([fetchKlines(item.symbol,interval,300),
   get('/fapi/v1/ticker/bookTicker',{symbol:item.symbol}),get('/fapi/v1/depth',{symbol:item.symbol,limit:'100'})]);
  const others=['BTCUSDT','ETHUSDT','SOLUSDT'].filter(s=>s!==item.symbol);
  const bench=await fetchKlines(others[0],interval,300),peer=await fetchKlines(others[1],interval,300);
  const ticker={symbol:item.symbol,bidPrice:Number(tickerRaw.bidPrice),bidQty:Number(tickerRaw.bidQty),
   askPrice:Number(tickerRaw.askPrice),askQty:Number(tickerRaw.askQty)};
  const orderBook={bids:depthRaw.bids.map(x=>[Number(x[0]),Number(x[1])]),asks:depthRaw.asks.map(x=>[Number(x[0]),Number(x[1])])};
  const symMeta=exInfo.symbols.find(s=>s.symbol===item.symbol),pf=symMeta?.filters?.find(f=>f.filterType==='PRICE_FILTER');
  const engine=createDefaultEngine(),end=candles.length-1,begin=Math.max(140,end-60);
  for(let i=begin;i<=end;i++){const c=candles[i];
   engine.evaluateAll({symbol:item.symbol,timeframe:tf,candles:candles.slice(0,i+1),benchmarkCandles:bench.slice(0,i+1),
    peerCandles:{[others[1]]:peer.slice(0,i+1)},ticker,orderBook,now:c.openTime+TIMEFRAME_META[tf].intervalMs});}
  const now=Date.now(),snapshot=engine.evaluateAll({symbol:item.symbol,timeframe:tf,candles,
   benchmarkCandles:bench,peerCandles:{[others[1]]:peer},ticker,orderBook,now});
  const signal=buildQuantSignal({snapshot,candles,ticker,now,intervalMs:TIMEFRAME_META[tf].intervalMs,tickSize:pf?.tickSize||null});
  quantResults.push({symbol:item.symbol,timeframe:tf,signal_state:signal.signal_state,direction:signal.direction,
   composite_alpha_score:signal.composite_alpha_score,risk_filter_strength:signal.risk_filter_strength,
   blockers:signal.blockers,trade_plan_proposed:!!signal.trade_plan});
 }catch(e){quantResults.push({symbol:item.symbol,timeframe:tf,error:String(e.message||e).slice(0,140)});}
}
const blockerCounts={};for(const q of quantResults)for(const b of q.blockers||[])blockerCounts[b]=(blockerCounts[b]||0)+1;
const out={generated_at:new Date().toISOString(),source:'env-configured allowlisted public Binance USD-M proxy',
 thresholds:{confidence:0.65,risk:0.60},universe:{exchange_symbols:exInfo.symbols.length,eligible_usdtm_perpetuals:eligible.length,
  slice_size:slice.length,offset,tickers_ok:tickers.length,ticker_errors:tickerErrors,
  candidates:candidates.map(c=>({symbol:c.symbol,quoteVolumeUsd:c.quoteVolumeUsd,rank:c.rank}))},
 ict:{tested:ictResults.length,signal_ready:ready.length,
  by_status:ictResults.reduce((a,x)=>{a[x.status]=(a[x.status]||0)+1;return a;},{}),results:ictResults},
 quant:{evaluated:quantResults.length,signal_ready:quantResults.filter(q=>q.signal_state==='SIGNAL_READY').length,
  blocker_counts:blockerCounts,results:quantResults},
 residual:'W1 klines still rejected by proxy (INVALID_QUANT_BINANCE_INTERVAL); no proxy deploy performed',
 conclusion:quantResults.some(q=>q.signal_state==='SIGNAL_READY')?'GENUINE_SIGNAL_PASSED':'BLOCKED_NO_GENUINE_SIGNAL'};
const t=path.join(ROOT,'docs/quant/quant-universe-rotation-validation-20261231.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({universe:{eligible:eligible.length,sampled:slice.length,tickers_ok:tickers.length,
 candidates:candidates.map(c=>c.symbol)},ict:out.ict.by_status,quant_evaluated:out.quant.evaluated,
 quant_signal_ready:out.quant.signal_ready,blockerCounts,conclusion:out.conclusion},null,2));
