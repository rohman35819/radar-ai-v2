#!/usr/bin/env node
/** Aggregate forward gate RCA parts into durable report. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.RCA_OUT_DIR;
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','BNBUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','DOTUSDT'];
const TFS=['M30','H1','H4'];
const expected=SYMS.flatMap(s=>TFS.map(t=>s+':'+t));
const missing=expected.filter(k=>!fs.existsSync(path.join(DIR,k+'.json')));
if(missing.length){console.error('INCOMPLETE',missing.length);process.exit(2);}
const parts=expected.map(k=>JSON.parse(fs.readFileSync(path.join(DIR,k+'.json'),'utf8')));
const gateCounts={},methodCounts={},bySymTF=[],warmup={min_available:Infinity,min_history_ready:Infinity,formula_samples:[]};
const conflicts={total_bars:0,pos:0,neg:0,flat:0,all_methods_neutral:0,category_sign_split:0};
let totalBars=0;
for(const p of parts){
 const row={symbol:p.symbol,timeframe:p.timeframe,error:p.error||null,bars:p.bars.length,
   signal_ready_current:p.bars.filter(b=>b.signal_state==='SIGNAL_READY').length,
   gate_fail:{},method_signal:{},risk_pass:0,direction_pass:0};
 for(const b of p.bars){
  totalBars++;conflicts.total_bars++;conflicts.pos+=b.conflict.dir_pos;conflicts.neg+=b.conflict.dir_neg;conflicts.flat+=b.conflict.dir_flat;
  if(b.conflict.dir_pos>0&&b.conflict.dir_neg>0)conflicts.category_sign_split++;
  if(Object.values(b.methods).every(m=>m.direction==='NEUTRAL'))conflicts.all_methods_neutral++;
  warmup.min_available=Math.min(warmup.min_available,b.bars_available);
  warmup.min_history_ready=Math.min(warmup.min_history_ready,b.history_ready_count);
  warmup.formula_samples.push({formula_count:b.formula_count,evaluated_count:b.evaluated_count,history_ready_count:b.history_ready_count});
  if(b.risk>=0.60)row.risk_pass++;
  if(Math.abs(b.composite)>=0.65)row.direction_pass++;
  for(const bl of b.blockers){gateCounts[bl]=(gateCounts[bl]||0)+1;row.gate_fail[bl]=(row.gate_fail[bl]||0)+1;}
  for(const [name,m] of Object.entries(b.methods)){
   methodCounts[name]=methodCounts[name]||{bars:0,pass_direction:0,pass_risk:0,signal_ready:0};
   methodCounts[name].bars++;methodCounts[name].pass_direction+=m.pass_direction?1:0;
   methodCounts[name].pass_risk+=m.pass_risk?1:0;methodCounts[name].signal_ready+=m.signal_ready?1:0;
   row.method_signal[name]=(row.method_signal[name]||0)+(m.signal_ready?1:0);
  }
 }
 bySymTF.push(row);
}
const avg=(k)=>+(warmup.formula_samples.reduce((a,b)=>a+b[k],0)/warmup.formula_samples.length).toFixed(2);
const out={generated_at:new Date().toISOString(),source:'real public USD-M via allowlisted Hostless proxy',
 combinations:expected.length,bars_evaluated:totalBars,lookback_bars_per_combo:24,horizon_available:0,
 thresholds:{composite:0.65,risk:0.6},gate_failure_counts:gateCounts,method_counts:methodCounts,
 warmup_adequacy:{min_bars_available:warmup.min_available,avg_formula_count:avg('formula_count'),
  avg_evaluated_count:avg('evaluated_count'),avg_history_ready_count:avg('history_ready_count'),
  avg_history_ready_at_140_count:avg('history_ready_count'),min_history_ready_at_140_count:warmup.min_history_ready,
  engine_warmupBars:20,lookback_bars:24,blockers_FORMULA_HISTORY_WARMUP_REQUIRED:gateCounts['FORMULA_HISTORY_WARMUP_REQUIRED']||0},
 conflict_stats:conflicts,failure_matrix:bySymTF};
const target=path.join(ROOT,'docs/quant/quant-forward-gate-rca-20261223.json');
fs.writeFileSync(target+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(target+'.tmp',target);
console.log(JSON.stringify({combinations:out.combinations,bars:totalBars,gate_failure_counts:gateCounts,
 method_counts:methodCounts,warmup_adequacy:out.warmup_adequacy,conflict_stats:conflicts},null,2));
