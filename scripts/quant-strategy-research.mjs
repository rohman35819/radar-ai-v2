#!/usr/bin/env node
/** Isolated Quant strategy research. Never changes production gates or strategy. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = process.env.RADAR_RESEARCH_DATA_DIR;
if (!DATA) throw new Error('RADAR_RESEARCH_DATA_DIR required');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);
const { buildQuantSignal } = await import(new URL('./supabase/functions/nexus-quant-agent/signal.js', `file://${ROOT}/`).href);
const SYMS = ['BTCUSDT','ETHUSDT','SOLUSDT'], MONTHS = ['2025-01','2025-02','2025-03'];
const WARMUP = 140, TF = 'H1', INTERVAL_MS = 3_600_000, HORIZON = 12;
const FEE_BPS = 4, SLIP_BPS = 1, FUNDING_PER_BAR = 0.0001 / 3, LEV = 3;
const EQUITY = 10_000, NOTIONAL_CAP = 1_000, RISK_PCT = 0.01;
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function load() {
  const out = {}, checksums = {};
  for (const s of SYMS) {
    const rows = [];
    for (const m of MONTHS) {
      const zip = path.join(DATA, `${s}-1h-${m}.zip`), sum = path.join(DATA, `${s}-1h-${m}.zip.CHECKSUM`);
      const expected = fs.readFileSync(sum,'utf8').split(/\s+/)[0];
      const actual = sha(zip);
      if (expected !== actual) throw new Error(`CHECKSUM_MISMATCH:${s}:${m}`);
      checksums[`${s}-1h-${m}.zip`] = actual;
      const csv = path.join(DATA, `${s}-1h-${m}.csv`);
      for (const line of fs.readFileSync(csv,'utf8').trim().split('\n').slice(1)) {
        const p = line.split(',');
        rows.push({ openTime:+p[0], open:+p[1], high:+p[2], low:+p[3], close:+p[4], volume:+p[5], closeTime:+p[6] });
      }
    }
    rows.sort((a,b)=>a.openTime-b.openTime);
    out[s] = rows.filter((r,i)=>i===0||r.openTime!==rows[i-1].openTime);
  }
  return { out, checksums };
}
const { out: data, checksums } = load();
const bench = data.BTCUSDT;
const median = (a) => { if(!a.length) return 0; const s=[...a].sort((x,y)=>x-y), m=Math.floor(s.length/2); return s.length%2?s[m]:(s[m-1]+s[m])/2; };
const riskGate = (snap) => 0.5 + 0.5 * snap.riskFilterStrength;
const dirs = (snap) => (snap.formulas||[]).filter(f=>f.role==='SIGNAL'||f.role==='RET');
const cats = (snap) => Object.values(snap.categoryScores||{});

const METHODS = {
  current: (s) => s.compositeAlphaScore * riskGate(s),
  category_balanced: (s) => (cats(s).reduce((a,b)=>a+b,0)/cats(s).length) * riskGate(s),
  majority_consensus: (s) => { const c=cats(s), pos=c.filter(v=>v>0.05), neg=c.filter(v=>v<-0.05);
    if(pos.length>=2) return (pos.reduce((a,b)=>a+b,0)/pos.length)*riskGate(s);
    if(neg.length>=2) return (neg.reduce((a,b)=>a+b,0)/neg.length)*riskGate(s); return 0; },
  median_direction: (s) => median(dirs(s).map(f=>f.normalized)) * riskGate(s),
  momentum_regime: (s) => { const m=(s.formulas||[]).filter(f=>f.category==='return_momentum_volatility'&&f.role==='SIGNAL');
    const v=median(m.map(f=>f.normalized)); const vol=s.diagnostics?.realisedVolatility ?? 0;
    return (vol>0.001&&vol<0.03 ? v : 0) * riskGate(s); },
  risk_max: (s) => { const r=(s.formulas||[]).filter(f=>f.role==='RISK_FILTER').map(f=>f.normalized);
    return s.compositeAlphaScore * (0.5+0.5*Math.max(0,...r)); },
};

function backtest(candles, scores, i, atr) {
  const s = scores[i];
  if (!s || s.direction==='NEUTRAL' || Math.abs(s.score)<0.65 || s.risk<0.60) return null;
  const sign = s.direction==='LONG'?1:-1, entryBar=candles[i+1];
  if(!entryBar) return null;
  const entry = entryBar.open + sign*entryBar.open*SLIP_BPS/10000;
  const stopDist = Math.max(atr*1.8, entry*0.015);
  const sl = entry - sign*stopDist;
  const tps=[1,2,3].map(r=>entry+sign*stopDist*r), fr=[0.3,0.3,0.4];
  let rem=1, legs=[];
  for(let j=i+1;j<=Math.min(i+HORIZON,candles.length-1);j++){
    const b=candles[j];
    if(sign>0?b.low<=sl:b.high>=sl){ legs.push({f:rem,p:sl}); rem=0; break; }
    for(let k=0;k<3;k++){ if(rem<=0)break; if(sign>0?b.high>=tps[k]:b.low<=tps[k]){ legs.push({f:fr[k],p:tps[k]}); rem=Math.max(0,rem-fr[k]); } }
    if(rem<=0)break;
  }
  if(rem>0){ const last=candles[Math.min(i+HORIZON,candles.length-1)]; legs.push({f:rem,p:last.close}); }
  let pnl=0;
  for(const l of legs){ const n=Math.min(NOTIONAL_CAP,EQUITY*RISK_PCT*LEV/Math.max(stopDist/entry,0.01));
    const q=n/entry; pnl += (l.p-entry)*q*sign; pnl -= n*(FEE_BPS*2+SLIP_BPS*2)/10000; pnl -= n*FUNDING_PER_BAR*HORIZON; }
  return pnl;
}
function metrics(rows){
  if(!rows.length) return {samples:0,win_rate:null,profit_factor:null,expectancy:null,total_pnl:null,max_drawdown:null};
  let eq=0,peak=0,dd=0,wins=0,gw=0,gl=0;
  for(const p of rows){ eq+=p; peak=Math.max(peak,eq); dd=Math.max(dd,peak-eq); if(p>0){wins++;gw+=p;}else gl+=Math.abs(p); }
  return {samples:rows.length,win_rate:+(wins/rows.length).toFixed(4),profit_factor:gl>0?+(gw/gl).toFixed(4):null,
    expectancy:+(eq/rows.length).toFixed(6),total_pnl:+eq.toFixed(6),max_drawdown:+dd.toFixed(6)};
}

const store = {}, auditSamples = [];
for (const sym of SYMS) {
  const candles = data[sym];
  const eng = createDefaultEngine();
  for (const m of MONTHS) {
    const monthRows = candles.filter(c=>new Date(c.openTime).toISOString().slice(0,7)===m);
    const startAt = candles.findIndex(c=>c.openTime===monthRows[0].openTime);
    const endAt = startAt + monthRows.length;
    for (const method of Object.keys(METHODS)) store[method] = store[method] || {};
    for (let i=Math.max(WARMUP,startAt); i<endAt-HORIZON; i++) {
      const snap = eng.evaluateAll({symbol:sym,timeframe:TF,candles:candles.slice(0,i+1),benchmarkCandles:bench.slice(0,i+1),
        peerCandles:{BTCUSDT:bench.slice(0,i+1)},ticker:{bidPrice:candles[i].close*0.99995,askPrice:candles[i].close*1.00005,bidQty:2,askQty:2},
        orderBook:{bids:Array.from({length:20},(_,q)=>({price:candles[i].close*(1-0.0001*(q+1)),qty:2})),
          asks:Array.from({length:20},(_,q)=>({price:candles[i].close*(1+0.0001*(q+1)),qty:2}))},now:candles[i].closeTime});
      const signal = buildQuantSignal({snapshot:snap,candles:candles.slice(0,i+1),ticker:{bidPrice:candles[i].close*0.99995,askPrice:candles[i].close*1.00005},
        now:candles[i].closeTime,intervalMs:INTERVAL_MS,tickSize:0.01});
      const risk = snap.riskFilterStrength;
      for (const [name,fn] of Object.entries(METHODS)) {
        const score = fn(snap);
        const cand = {score, risk, direction: score>0?'LONG':score<0?'SHORT':'NEUTRAL'};
        const pnl = backtest(candles,{i:cand},i,snap.diagnostics?.atr ?? candles[i].close*0.01);
        const key = m==='2025-03' ? 'oos' : 'train';
        store[name][`${sym}:${key}`] = store[name][`${sym}:${key}`] || {all:[], signals:[]};
        store[name][`${sym}:${key}`].all.push({score,risk});
        if (Math.abs(score)>=0.65 && risk>=0.60) store[name][`${sym}:${key}`].signals.push({score,risk});
        if (pnl!==null) store[name][`${sym}:${key}`].pnls = (store[name][`${sym}:${key}`].pnls||[]).concat(pnl);
      }
      if (auditSamples.length<3 && i%200===0) auditSamples.push({symbol:sym,month:m,
        formulas:(snap.formulas||[]).map(f=>({id:f.id,category:f.category,role:f.role,weight:f.weight,normalized:f.normalized}))});
    }
  }
}
const report = {};
for (const [name,by] of Object.entries(store)) {
  report[name] = {};
  for (const split of ['train','oos']) {
    const rows = Object.entries(by).filter(([k])=>k.endsWith(':'+split)).map(([,v])=>v);
    const all = rows.flatMap(r=>r.all), sig = rows.flatMap(r=>r.signals), pnls = rows.flatMap(r=>r.pnls||[]);
    const scores = all.map(r=>r.score).filter(Number.isFinite);
    report[name][split] = {bars:all.length,signals:sig.length,metrics:metrics(pnls),
      max_abs_score: scores.length?+Math.max(...scores.map(Math.abs)).toFixed(6):null,
      pct_pass_direction: scores.length?+(sig.length/all.length).toFixed(6):0};
  }
}
const ev = {generated_at:new Date().toISOString(),dataset:{symbols:SYMS,months:MONTHS,checksums},
  methodology:{warmup:WARMUP,threshold:0.65,risk:0.60,fee_bps:FEE_BPS,slippage_bps:SLIP_BPS,
    funding_per_bar_usd_pct:FUNDING_PER_BAR,leverage:LEV,horizon:HORIZON,train:'2025-01..02',oos:'2025-03'},
  formula_audit_sample:auditSamples,methods:Object.fromEntries(Object.keys(METHODS).map(k=>[k,k])),report};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-strategy-research-evidence.json'),JSON.stringify(ev,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
