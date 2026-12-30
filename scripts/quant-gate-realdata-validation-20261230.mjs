#!/usr/bin/env node
/** Bounded real public-data validation of the fixed env-configured proxy source -> ICT -> Quant -> unchanged gates. */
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
const get=async(endpoint,params={})=>{const u=futuresUrl(source,endpoint,params);
 const r=await fetch(u,{signal:AbortSignal.timeout(20000),headers:{accept:'application/json'}});
 if(!r.ok)throw new Error('HTTP_'+r.status+':'+endpoint);
 return r.json();};
const exInfo=await get('/fapi/v1/exchangeInfo',{symbol:'BTCUSDT'});
const tickers=await get('/fapi/v1/ticker/24hr',{symbol:'BTCUSDT'});
const candidates=selectUsdmPerpetualUniverse({exchangeInfo:exInfo,tickers:Array.isArray(tickers)?tickers:[tickers],
 maxSymbols:10,minQuoteVolumeUsd:5000000});
const ictResults=[],quantResults=[];
const TFS=Object.keys(ICT_TIMEFRAMES);
for(const cand of candidates){
 for(const tf of TFS){
  const interval=TIMEFRAME_META[tf]?.binanceInterval||ICT_TIMEFRAMES[tf].interval;
  try{
   const raw=await get('/fapi/v1/klines',{symbol:cand.symbol,interval,limit:'120'});
   const candles=parseBinanceKlines(raw).filter(c=>c.closeTime<Date.now());
   const last=candles[candles.length-1];if(!last)throw new Error('NO_CLOSED_CANDLE');
   const res=detectIctSetup({candles,timeframe:tf,now:Date.now()});
   ictResults.push({symbol:cand.symbol,timeframe:tf,status:res.status,bias:res.bias,score:res.confluenceScore,
    closed_candle_at:last.closeTime?new Date(last.closeTime).toISOString():null});
  }catch(e){ictResults.push({symbol:cand.symbol,timeframe:tf,status:'ERROR',error:String(e.message||e).slice(0,120)});}
 }
}
const ready=ictResults.filter(x=>x.status==='SIGNAL_READY');
const fetchKlines=(sym,interval,limit=300)=>get('/fapi/v1/klines',{symbol:sym,interval,limit}).then(parseBinanceKlines)
 .then(cs=>cs.filter(c=>c.closeTime<Date.now()).map(c=>({openTime:c.openTime,open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume})));
for(const item of ready.slice(0,12)){
 const tf=item.timeframe,interval=TIMEFRAME_META[tf]?.binanceInterval||ICT_TIMEFRAMES[tf].interval;
 try{
  const [candles,tickerRaw,depthRaw]=await Promise.all([
   fetchKlines(item.symbol,interval,300),
   get('/fapi/v1/ticker/bookTicker',{symbol:item.symbol}),
   get('/fapi/v1/depth',{symbol:item.symbol,limit:'100'}),
  ]);
  const others=['BTCUSDT','ETHUSDT','SOLUSDT'].filter(s=>s!==item.symbol);
  const bench=await fetchKlines(others[0],interval,300),peer=await fetchKlines(others[1],interval,300);
  const ticker={symbol:item.symbol,bidPrice:Number(tickerRaw.bidPrice),bidQty:Number(tickerRaw.bidQty),
   askPrice:Number(tickerRaw.askPrice),askQty:Number(tickerRaw.askQty)};
  const orderBook={bids:depthRaw.bids.map(x=>[Number(x[0]),Number(x[1])]),asks:depthRaw.asks.map(x=>[Number(x[0]),Number(x[1])])};
  const symMeta=exInfo.symbols.find(s=>s.symbol===item.symbol);
  const pf=symMeta?.filters?.find(f=>f.filterType==='PRICE_FILTER');
  const engine=createDefaultEngine();
  const end=candles.length-1,start=Math.max(140,end-60);
  for(let i=start;i<=end;i++){
   const c=candles[i];
   engine.evaluateAll({symbol:item.symbol,timeframe:tf,candles:candles.slice(0,i+1),
    benchmarkCandles:bench.slice(0,i+1),peerCandles:{[others[1]]:peer.slice(0,i+1)},
    ticker,orderBook,now:c.openTime+(TIMEFRAME_META[tf]?.intervalMs||3600000)});
  }
  const now=Date.now(),snapshot=engine.evaluateAll({symbol:item.symbol,timeframe:tf,candles,
   benchmarkCandles:bench,peerCandles:{[others[1]]:peer},ticker,orderBook,now});
  const signal=buildQuantSignal({snapshot,candles,ticker,now,intervalMs:TIMEFRAME_META[tf].intervalMs,
   tickSize:pf?.tickSize||null});
  quantResults.push({symbol:item.symbol,timeframe:tf,signal_state:signal.signal_state,direction:signal.direction,
   composite_alpha_score:signal.composite_alpha_score,risk_filter_strength:signal.risk_filter_strength,
   blockers:signal.blockers,trade_plan_proposed:!!signal.trade_plan,
   formula_evaluated:signal.formula_quality?.evaluated_count,formula_history_ready:signal.formula_quality?.history_ready_count});
 }catch(e){quantResults.push({symbol:item.symbol,timeframe:tf,error:String(e.message||e).slice(0,160)});}
}
const blockerCounts={};for(const q of quantResults)for(const b of q.blockers||[])blockerCounts[b]=(blockerCounts[b]||0)+1;
const out={generated_at:new Date().toISOString(),source:'env-configured allowlisted public Binance USD-M proxy (RADAR_BINANCE_PROXY_BASE)',
 thresholds:{confidence:0.65,risk:0.60},candidates:candidates.map(c=>c.symbol),
 proxy_limitations:['ticker/24hr requires symbol on the live proxy (parameterless request HTTP 400): universe selection returns only 1 candidate (BTCUSDT) until BOS approves a proxy allowlist change/deploy',
  'klines?interval=1w rejected by live proxy with INVALID_QUANT_BINANCE_INTERVAL (HTTP 400): W1 live scan blocked by proxy config, not worker code'],
 ict:{tested:ictResults.length,signal_ready:ready.length,by_status:ictResults.reduce((a,x)=>{a[x.status]=(a[x.status]||0)+1;return a;},{}),results:ictResults},
 quant:{evaluated:quantResults.length,signal_ready:quantResults.filter(q=>q.signal_state==='SIGNAL_READY').length,
  blocker_counts:blockerCounts,results:quantResults},
 conclusion:quantResults.some(q=>q.signal_state==='SIGNAL_READY')?'GENUINE_SIGNAL_PASSED':'BLOCKED_NO_GENUINE_SIGNAL'};
const t=path.join(ROOT,'docs/quant/quant-gate-realdata-validation-20261230.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({ict:out.ict.by_status,quant_evaluated:out.quant.evaluated,
 quant_signal_ready:out.quant.signal_ready,blocker_counts:blockerCounts,conclusion:out.conclusion},null,2));
