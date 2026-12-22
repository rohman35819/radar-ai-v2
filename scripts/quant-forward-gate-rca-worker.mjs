#!/usr/bin/env node
/** Read-only forward gate RCA worker (disjoint symbol subset). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/, '');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE required');
const W = Number(process.env.RCA_WORKER || 0), NW = Number(process.env.RCA_WORKERS || 4);
const OUTDIR = process.env.RCA_OUT_DIR;
if (!OUTDIR) throw new Error('RCA_OUT_DIR required');
fs.mkdirSync(OUTDIR, { recursive: true });
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const { buildQuantSignal } = await import(new URL('./supabase/functions/nexus-quant-agent/signal.js', `file://${ROOT}/`).href);
const SYMS = ['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','BNBUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','DOTUSDT'];
const TFS = [['M30','30m',1_800_000],['H1','1h',3_600_000],['H4','4h',14_400_000]];
const WARMUP = 140, LOOKBACK = 24;
const get = async (ep,p={}) => {
 const q = new URLSearchParams({ path: ep, ...p });
 const { stdout } = await run('curl', ['-sS','--fail','--max-time','25', `${BASE}?${q}`], { encoding:'utf8', maxBuffer:40*1024*1024 });
 return JSON.parse(stdout);
};
const parse = raw => raw.map(r=>({openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]})).filter(c=>c.closeTime<Date.now());
const median = a => { if(!a.length)return 0; const s=[...a].sort((x,y)=>x-y), m=Math.floor(s.length/2); return s.length%2?s[m]:(s[m-1]+s[m])/2; };
const rg = s => 0.5 + 0.5*s.riskFilterStrength;
const dirs = s => (s.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
const cats = s => Object.values(s.categoryScores||{});
const METHODS = {
 current: s => s.compositeAlphaScore*rg(s),
 category_balanced: s => (cats(s).reduce((a,b)=>a+b,0)/cats(s).length)*rg(s),
 median_direction: s => median(dirs(s).map(f=>f.normalized))*rg(s),
 momentum_regime: s => { const m=(s.formulas||[]).filter(f=>f.category==='return_momentum_volatility'&&f.role==='SIGNAL');
   const v=median(m.map(f=>f.normalized)), vol=s.diagnostics?.realisedVolatility??0; return (vol>0.001&&vol<0.03?v:0)*rg(s); },
};
const mySymbols = SYMS.filter((_,i)=>i%NW===W);
for (const [tf,iv,ms] of TFS) {
  const bench = parse(await get('/fapi/v1/klines',{symbol:'BTCUSDT',interval:iv,limit:'300'}));
  for (const symbol of mySymbols) {
    const part = path.join(OUTDIR, `${symbol}:${tf}.json`);
    if (fs.existsSync(part)) { console.log('SKIP',symbol,tf); continue; }
    const t0 = Date.now();
    try {
      const candles = parse(await get('/fapi/v1/klines',{symbol,interval:iv,limit:'300'}));
      if (candles.length < WARMUP+1) throw new Error('INSUFFICIENT_CANDLES');
      const eng = createDefaultEngine();
      const mk = c => ({ ticker:{bidPrice:c.close*0.99995,askPrice:c.close*1.00005,bidQty:2,askQty:2},
        orderBook:{bids:Array.from({length:20},(_,i)=>({price:c.close*(1-0.0001*(i+1)),qty:2})),
          asks:Array.from({length:20},(_,i)=>({price:c.close*(1+0.0001*(i+1)),qty:2}))},now:c.closeTime });
      for (let i=WARMUP;i<candles.length;i++){ const m=mk(candles[i-1]);
        eng.evaluateAll({symbol,timeframe:tf,candles:candles.slice(0,i),benchmarkCandles:bench.slice(0,i),
          peerCandles:{BTCUSDT:bench.slice(0,i)},...m}); }
      const start = Math.max(WARMUP, candles.length-LOOKBACK), bars = [];
      for (let i=start;i<candles.length;i++) {
        const m = mk(candles[i]);
        const snap = eng.evaluateAll({symbol,timeframe:tf,candles:candles.slice(0,i+1),benchmarkCandles:bench.slice(0,i+1),
          peerCandles:{BTCUSDT:bench.slice(0,i+1)},...m});
        const sig = buildQuantSignal({snapshot:snap,candles:candles.slice(0,i+1),ticker:m.ticker,
          now:candles[i].closeTime,intervalMs:ms,tickSize:0.01});
        const gates = Object.fromEntries((sig.gate_reasons||[]).map(g=>[g.code,g.passed]));
        const d = dirs(snap).map(f=>f.normalized).filter(Number.isFinite);
        const methods = {};
        for (const [name,fn] of Object.entries(METHODS)) {
          const sc = fn(snap), risk = snap.riskFilterStrength;
          methods[name] = { score:+sc.toFixed(6), abs:Math.abs(sc), pass_direction:Math.abs(sc)>=0.65,
            pass_risk:risk>=0.60, signal_ready:Math.abs(sc)>=0.65&&risk>=0.60, direction:sc>0?'LONG':sc<0?'SHORT':'NEUTRAL' };
        }
        bars.push({ as_of:new Date(candles[i].closeTime).toISOString(), data_age_ms:Date.now()-candles[i].closeTime-0,
          bars_available:i+1, formula_count:(snap.formulas||[]).length,
          evaluated_count:(snap.formulas||[]).filter(f=>f.raw!==null&&Number.isFinite(f.raw)).length,
          history_ready_count:(snap.formulas||[]).filter(f=>f.raw!==null&&Number.isFinite(f.raw)&&Number(f.samples)>=140).length,
          composite:snap.compositeAlphaScore, risk:snap.riskFilterStrength, direction:snap.direction,
          signal_state:sig.signal_state, blockers:sig.blockers||[], gates,
          conflict:{dir_pos:d.filter(x=>x>0.05).length,dir_neg:d.filter(x=>x<-0.05).length,
            dir_flat:d.filter(x=>Math.abs(x)<=0.05).length,category_scores:cats(snap).map(x=>+x.toFixed(4))},
          methods });
      }
      const obj = { symbol, timeframe:tf, duration_ms:Date.now()-t0, bars_evaluated:bars.length,
        warmup_bars:WARMUP, lookback_bars:LOOKBACK, bars };
      fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
      console.log('DONE',symbol,tf,'ms',obj.duration_ms);
    } catch (e) {
      const obj = { symbol, timeframe:tf, error:String(e.message||e).slice(0,200), bars:[] };
      fs.writeFileSync(part+'.tmp',JSON.stringify(obj));fs.renameSync(part+'.tmp',part);
      console.log('ERROR',symbol,tf,obj.error);
    }
  }
}
