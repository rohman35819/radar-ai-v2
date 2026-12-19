#!/usr/bin/env node
/** Reproducible historical real-signal scan from official Binance public archives. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const RAW = path.join(ROOT, 'data/paper-historical-signal-scan/raw');
fs.mkdirSync(RAW, { recursive: true });
const months=['2025-01'], symbols=['BTCUSDT','ETHUSDT','SOLUSDT'];
function load(symbol) {
  const rows=[];
  for (const m of months) {
    const zipName=`${symbol}-1h-${m}.zip`;
    const zipPath=path.join(RAW,zipName);
    if (!fs.existsSync(zipPath)) execFileSync('curl',['-sS','--max-time','60','-o',zipPath,
      `https://data.binance.vision/data/futures/um/monthly/klines/${symbol}/1h/${zipName}`]);
    execFileSync('unzip',['-oq',zipPath,'-d',RAW]);
    const csv=path.join(RAW,zipName.replace('.zip','.csv'));
    const lines=fs.readFileSync(csv,'utf8').trim().split('\n').filter(Boolean);
    for (const line of lines.slice(1)) {
      const p=line.split(',');
      const row={openTime:Number(p[0]),open:Number(p[1]),high:Number(p[2]),low:Number(p[3]),
        close:Number(p[4]),volume:Number(p[5]),closeTime:Number(p[6])};
      if (Number.isFinite(row.openTime) && Number.isFinite(row.closeTime)) rows.push(row);
    }
  }
  return rows.sort((a,b)=>a.openTime-b.openTime);
}
const btc=load('BTCUSDT'), eth=load('ETHUSDT'), sol=load('SOLUSDT');
const byTime=(arr)=>new Map(arr.map(c=>[c.openTime,c]));
const bMap=byTime(btc), eMap=byTime(eth);
const aligned=(arr,map)=>arr.map(c=>map.get(c.openTime)).filter(Boolean);
const found=[];
for (const [symbol,arr] of [['BTCUSDT',btc],['ETHUSDT',eth],['SOLUSDT',sol]]) {
  const bm=symbol==='BTCUSDT'?aligned(arr,eMap):aligned(arr,bMap);
  const peers=symbol==='BTCUSDT'?{ETHUSDT:bm}:{BTCUSDT:bm};
  if (bm.length<160||arr.length<160) continue;
  const engine=createDefaultEngine(); let last=null;
  for (let i=150;i<=Math.min(arr.length,bm.length);i++) {
    const c=arr[i-1], b=bm[i-1];
    last=engine.evaluateAll({symbol,timeframe:'H1',candles:arr.slice(0,i),benchmarkCandles:bm.slice(0,i),
      peerCandles:Object.fromEntries(Object.entries(peers).map(([k,v])=>[k,v.slice(0,i)])),
      ticker:{symbol,bidPrice:c.close*0.99995,bidQty:2,askPrice:c.close*1.00005,askQty:2},
      orderBook:{bids:Array.from({length:10},(_,j)=>({price:c.close*(1-0.0001*(j+1)),qty:2})),
        asks:Array.from({length:10},(_,j)=>({price:c.close*(1+0.0001*(j+1)),qty:2}))},now:c.closeTime});
    const score=Number(last.compositeAlphaScore);
    if (last.direction!=='NEUTRAL'&&Math.abs(score)>=0.65) {
      found.push({symbol,timeframe:'H1',as_of:new Date(c.closeTime).toISOString(),direction:last.direction,
        score,price:c.close,index:i,remaining:arr.length-i}); break;
    }
  }
}
const outDir=path.join(ROOT,'data/paper-historical-signal-scan');
fs.mkdirSync(outDir,{recursive:true});
const report={generated_at:new Date().toISOString(),
  source:'https://data.binance.vision/data/futures/um/monthly/klines/<SYMBOL>/1h/<SYMBOL>-1h-2025-01.zip',
  months,timeframe:'H1',threshold:0.65,symbols,count:found.length,candidates:found};
fs.writeFileSync(path.join(outDir,'scan.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
