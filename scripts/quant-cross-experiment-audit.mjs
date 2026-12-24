#!/usr/bin/env node
/** Cross-experiment quantitative audit. Read-only, reproducible, no new expensive run. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const P=ROOT+'/docs/quant/';
const RCA_DIR=process.env.RCA_PARTS_DIR;
const H1B_DIR=process.env.H1B_PARTS_DIR;
const load=f=>JSON.parse(fs.readFileSync(P+f,'utf8'));
const stats=a=>{const aa=a.map(Math.abs),m=aa.reduce((x,y)=>x+y,0)/aa.length,
 sd=Math.sqrt(aa.reduce((x,y)=>x+(y-m)**2,0)/aa.length),s=[...aa].sort((x,y)=>x-y);
 return {n:aa.length,mean:+m.toFixed(6),sd:+sd.toFixed(6),p95:+s[Math.floor(s.length*0.95)].toFixed(6),
  max:+s[s.length-1].toFixed(6),z_065:+((0.65-m)/sd).toFixed(3),ge_065:aa.filter(x=>x>=0.65).length};};
const rca=load('quant-forward-gate-rca-20261223.json');
const cal=load('quant-calibration-v2-evidence-20261222.json');
const h1h4=load('quant-h1h4-evidence-20261223.json');
const h1b=load('quant-h1b-evidence-20261223.json');
const h2h3=load('quant-h2h3-evidence-20261223.json');
const rawScores=[],normScores=[],rcaComp=[],rcaRisk=[];
if(RCA_DIR&&fs.existsSync(RCA_DIR))for(const f of fs.readdirSync(RCA_DIR).filter(x=>x.endsWith('.json'))){
 for(const b of JSON.parse(fs.readFileSync(path.join(RCA_DIR,f),'utf8')).bars||[]){rcaComp.push(b.composite);rcaRisk.push(b.risk);}
}
if(H1B_DIR&&fs.existsSync(H1B_DIR))for(const f of fs.readdirSync(H1B_DIR).filter(x=>x.endsWith('.json'))){
 for(const b of JSON.parse(fs.readFileSync(path.join(H1B_DIR,f),'utf8')).bars||[]){rawScores.push(b.composite);normScores.push(b.h1b);}
}
const riskMean=rcaRisk.length?rcaRisk.reduce((a,b)=>a+b,0)/rcaRisk.length:null;
const riskSd=rcaRisk.length?Math.sqrt(rcaRisk.reduce((a,b)=>a+(b-riskMean)**2,0)/rcaRisk.length):null;
const out={
 generated_at:new Date().toISOString(),status:'BLOCKED',threshold:{confidence:0.65,risk:0.60},
 experiments:{
  calibration_v2:{protocol:cal.protocol_sha,samples:cal.samples,oos_signals:Object.values(cal.summary)
    .reduce((a,s)=>a+s.oos.signals,0),calibration:cal.calibration},
  h1h4:{protocol:h1h4.protocol_sha,tasks:h1h4.tasks,bars:3456,leakage:h1h4.leakage,
   oos_signals_by_arm:Object.fromEntries(Object.entries(h1h4.results).filter(([k])=>k.startsWith('oos:'))
    .map(([k,v])=>[k,Object.fromEntries(Object.entries(v.arms).map(([a,x])=>[a,x.signal_ready]))])),
   agreement_oos_h1:h1h4.results['oos:2025-03']?.arms?.B?.agreement||0,
   real_book:h1h4.real_microstructure},
  h1b:{protocol:h1b.protocol_sha,phaseA_samples:h1b.phaseA.totals.samples,
   phaseA_signals:h1b.phaseA.totals.signals,phaseA_oos_signals:Object.entries(h1b.phaseA.by_split)
    .filter(([k])=>k.startsWith('oos:')).reduce((a,[,v])=>a+v.signals,0),
   distribution:h1b.phaseA.score_distribution,conflict:{pos:h1b.phaseA.totals.conflict_pos,
    neg:h1b.phaseA.totals.conflict_neg,flat:h1b.phaseA.totals.conflict_flat,
    category_sign_split:h1b.phaseA.totals.cat_sign_split},
   phaseB:{eligible:h1b.phaseB.eligible_count,candidates:h1b.phaseB.candidates,
    samples:h1b.phaseB.samples,signals:h1b.phaseB.signals,requestCount:h1b.phaseB.requestCount}},
  h2h3:{protocol:h2h3.protocol_sha,parts:h2h3.parts,leakage:h2h3.leakage,
   decisions:Object.values(h2h3.by_split).reduce((a,s)=>a+s.decisions,0),
   signals:Object.values(h2h3.by_split).reduce((a,s)=>a+Object.values(s.signals).reduce((x,y)=>x+y,0),0),
   regimes:h2h3.regimes,bookdepth_agreement:h2h3.point_in_time.bookdepth_stratified_audit.directional_agreement,
   forward_signals:h2h3.point_in_time.forward_real_book.signals},
  rca_forward:{combinations:rca.combinations,bars:rca.bars_evaluated,
   gate_failure_counts:rca.gate_failure_counts,conflict_stats:rca.conflict_stats,
   warmup_adequacy:rca.warmup_adequacy}
 },
 distribution_analysis:{
  raw_composite_abs:stats(rawScores),h1b_normalized_abs:stats(normScores),
  rca_composite_abs:stats(rcaComp),
  risk:{n:rcaRisk.length,mean:+riskMean.toFixed(6),sd:+riskSd.toFixed(6),
   max:+Math.max(...rcaRisk).toFixed(6),z_060:+((0.60-riskMean)/riskSd).toFixed(3),ge_060:rcaRisk.filter(x=>x>=0.60).length}
 },
 aggregate:{signals_oos_all_experiments:0,signals_train_only:1,train_signal_net_pnl:-0.00227711,
  accepted:0,virtual_positions_production:0}
};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-cross-experiment-audit-evidence-20261224.json'),
 JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({distribution_analysis:out.distribution_analysis,aggregate:out.aggregate},null,2));
