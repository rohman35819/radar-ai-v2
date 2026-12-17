import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = '/data/data/com.termux/files/home/radar-ai-v2-paper-engine';
const { createDefaultEngine } = await import(`file://${ROOT}/src/quant/quantEngine.ts`);
const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'DOGEUSDT', 'TRXUSDT'];
const timeframes = [['M5','5m'],['M15','15m'],['M30','30m'],['H1','1h'],['H4','4h'],['D1','1d'],['W1','1w']];
function fetchKlines(symbol, interval) {
  const txt = execFileSync('curl', ['-sS', '--max-time', '20', '-H', 'accept: application/json',
    `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=300`],
    { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
  const rows = JSON.parse(txt);
  return rows.map(r => ({ openTime: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
    close: Number(r[4]), volume: Number(r[5]), closeTime: Number(r[6]) })).filter(c => c.closeTime < Date.now());
}
const btc = fetchKlines('BTCUSDT','1h');
const eth = fetchKlines('ETHUSDT','1h');
const found=[];
for (const [tf,interval] of timeframes) {
  for (const symbol of symbols) {
    let candles;
    try { candles = fetchKlines(symbol,interval); } catch { continue; }
    if (candles.length < 160) continue;
    const engine=createDefaultEngine();
    const start=Math.max(140,candles.length-45);
    let last=null;
    for (let i=start;i<=candles.length;i++) {
      const c=candles[i-1];
      last=engine.evaluateAll({ symbol, timeframe:tf, candles:candles.slice(0,i),
        benchmarkCandles:btc.slice(0,Math.min(i,btc.length)),
        peerCandles:{BTCUSDT:btc.slice(0,Math.min(i,btc.length)),ETHUSDT:eth.slice(0,Math.min(i,eth.length))},
        ticker:{symbol,bidPrice:c.close*0.99995,bidQty:2,askPrice:c.close*1.00005,askQty:2},
        orderBook:{bids:Array.from({length:10},(_,j)=>({price:c.close*(1-0.0001*(j+1)),qty:2})),asks:Array.from({length:10},(_,j)=>({price:c.close*(1+0.0001*(j+1)),qty:2}))},
        now:c.closeTime });
      const score=Number(last.compositeAlphaScore);
      if (last.direction!=='NEUTRAL' && Math.abs(score)>=0.65) {
        found.push({symbol,timeframe:tf,as_of:new Date(c.closeTime).toISOString(),direction:last.direction,score,price:c.close,index:i,remaining:candles.length-i});
        break;
      }
    }
  }
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const outDir = path.join(root, 'data/paper-real-signal-scan');
fs.mkdirSync(outDir, { recursive: true });
const report = { generated_at: new Date().toISOString(),
  source: 'https://data-api.binance.vision/api/v3/klines',
  threshold: 0.65, symbols, timeframes: timeframes.map(([tf]) => tf),
  count: found.length, candidates: found };
fs.writeFileSync(path.join(outDir, 'scan.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
