#!/usr/bin/env node
/** Live real-book forward check using frozen train/validation calibration. */
import { execFile } from 'node:child_process';import { promisify } from 'node:util';
import fs from 'node:fs';import path from 'node:path';
const run=promisify(execFile);
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const BASE=(process.env.RADAR_BINANCE_PROXY_BASE||'').replace(/\/$/,'');
const DIR=process.env.STRUCT_OUT_DIR;if(!BASE.startsWith('https://')||!DIR)throw new Error('env required');
const {createDefaultEngine}=await import(new URL('./src/quant/quantEngine.ts',`file://${ROOT}/`).href);
const get=async(ep,p={})=>{const q=new URLSearchParams({path:ep,...p});let last;
 for(let a=0;a<4;a++){try{const {stdout}=await run('curl',['-sS','--fail','--max-time','20',`${BASE}?${q}`],
  {encoding:'utf8',maxBuffer:40*1024*1024});return JSON.parse(stdout);}catch(e){last=e;await new Promise(r=>setTimeout(r,400*(a+1)));}}
 throw last;};
const parse=raw=>raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const sig=x=>1/(1+Math.exp(-x)),lr=0.01;
const parts=fs.readdirSync(path.join(DIR,'parts')).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(DIR,'parts',f),'utf8')));
const hist=parts.flatMap(p=>p.decisions),train=hist.filter(r=>r.as_of<'2025-01-01'),val=hist.filter(r=>r.as_of>='2025-01-01'&&r.as_of<'2025-07-01');
let a=0,b=0;for(let e=0;e<400;e++){let ga=0,gb=0;for(const r of train){const p=sig(a+b*r.abs_alpha),err=(r.hit12?1:0)-p;ga+=err;gb+=err*r.abs_alpha;}
 a+=lr*ga/train.length;b+=lr*gb/train.length;}
const brier=(rs,fn)=>rs.reduce((s,r)=>s+Math.pow(fn(r)-(r.hit12?1:0),2),0)/rs.length;
const chosen=brier(val,r=>sig(a+b*r.abs_alpha))<brier(val,()=>0.5)?'logistic':'constant';
const conf=x=>chosen==='logistic'?sig(a+b*x):0.5;
const eng=createDefaultEngine(),defs=eng.listFormulas().filter(f=>['return_momentum_volatility','mean_reversion_statarb'].includes(f.category)&&['SIGNAL','RET'].includes(f.role||'SIGNAL'));
const rows=[],requestCount={klines:0,bookTicker:0,depth:0};
for(const sym of ['BTCUSDT','ETHUSDT','SOLUSDT']){
 requestCount.klines++;const raw=parse(await get('/fapi/v1/klines',{symbol:sym,interval:'1h',limit:'300'}));
 requestCount.bookTicker++;requestCount.depth++;
 const [tick,dep]=await Promise.all([get('/fapi/v1/ticker/bookTicker',{symbol:sym}),get('/fapi/v1/depth',{symbol:sym,limit:'100'})]);
 const bid=+tick.bidPrice,ask=+tick.askPrice,spreadBps=(ask-bid)/((ask+bid)/2)*10000;
 const depthUsd=(dep.bids||[]).reduce((s,l)=>s+(+l[0])*(+l[1]),0)+(dep.asks||[]).reduce((s,l)=>s+(+l[0])*(+l[1]),0);
 const mk={ticker:{bidPrice:bid,askPrice:ask,bidQty:+tick.bidQty,askQty:+tick.askQty},
  orderBook:{bids:(dep.bids||[]).map(l=>({price:+l[0],qty:+l[1]})),asks:(dep.asks||[]).map(l=>({price:+l[0],qty:+l[1]}))}};
 const start=Math.max(140,raw.length-24);
 for(let i=start;i<raw.length;i++){
  const snap=eng.evaluateAll({symbol:sym,timeframe:'H1',candles:raw.slice(0,i+1),benchmarkCandles:raw.slice(0,i+1),
   peerCandles:{BTCUSDT:raw.slice(0,i+1)},...mk,now:raw[i].closeTime});
  const byId=new Map((snap.formulas||[]).map(f=>[f.id,f]));
  const contrib=defs.map(d=>byId.get(d.id)).filter(f=>f&&f.raw!==null&&Number.isFinite(f.normalized));
  const ws=contrib.reduce((s,f)=>s+Math.abs(f.weight),0);
  const A=ws>0?Math.tanh(contrib.reduce((s,f)=>s+f.weight*f.normalized,0)/ws):0;
  const closes=raw.slice(i-139,i+1).map(x=>x.close),rets=[];
  for(let k=1;k<closes.length;k++)rets.push(Math.log(closes[k]/closes[k-1]));
  const mu=rets.reduce((s,x)=>s+x,0)/rets.length,vol=Math.sqrt(rets.reduce((s,x)=>s+(x-mu)**2,0)/rets.length)*Math.sqrt(24*365);
  let peak=closes[0],dd=0;for(const p of closes){peak=Math.max(peak,p);dd=Math.max(dd,(peak-p)/peak);}
  const rsp=(raw[i].high-raw[i].low)/raw[i].close*10000,liq=median(raw.slice(Math.max(0,i-20),i).map(x=>x.close*x.volume));
  const factors={vol:clamp(1-(vol-0.2)/0.8,0,1),spread:clamp(1-spreadBps/10,0,1),liq:clamp(Math.log10(Math.max(depthUsd,1)/250000)/2,0,1),dd:clamp(1-dd/0.15,0,1)};
  const riskInd=Object.values(factors).reduce((s,x)=>s+x,0)/4;
  const c1=Math.abs(A),c2=conf(c1),riskE=snap.riskFilterStrength;
  rows.push({sym,as_of:new Date(raw[i].closeTime).toISOString(),alpha:+A.toFixed(6),
   stage1:c1>=0.65&&riskE>=0.60,stage2:c2>=0.65&&riskE>=0.60,stage3:c2>=0.65&&riskInd>=0.60,
   spreadBps:+spreadBps.toFixed(4),depthUsd:+depthUsd.toFixed(2),rsp:+rsp.toFixed(4),liqProxy:+liq.toFixed(2),
   risk_engine:+riskE.toFixed(6),risk_independent:+riskInd.toFixed(6),conf_calibrated:+c2.toFixed(6)});
 }
}
const out={generated_at:new Date().toISOString(),calibration:{chosen,intercept:+a.toFixed(6),slope:+b.toFixed(6)},
 requestCount,samples:rows.length,signals:{stage1:rows.filter(r=>r.stage1).length,
 stage2:rows.filter(r=>r.stage2).length,stage3:rows.filter(r=>r.stage3).length},rows};
fs.writeFileSync(path.join(DIR,'forward.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify({requestCount,samples:out.samples,signals:out.signals,calibration:out.calibration},null,2));
