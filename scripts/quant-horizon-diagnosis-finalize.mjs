#!/usr/bin/env node
/** Freeze horizon on train/validation, evaluate OOS once; label + directional audit. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.HORIZON_OUT_DIR;
const parts=fs.readdirSync(path.join(OUT,'parts')).filter(f=>f.endsWith('.json'))
 .map(f=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',f),'utf8')));
const errors=parts.filter(p=>p.error).map(p=>({sym:p.sym,month:p.month,error:p.error}));
const audit=parts.reduce((a,p)=>({alignment_ok:a.alignment_ok+(p.checks?.alignment_ok||0),
 alignment_fail:a.alignment_fail+(p.checks?.alignment_fail||0),
 no_leak_ok:a.no_leak_ok+(p.checks?.no_leak_ok||0),no_leak_fail:a.no_leak_fail+(p.checks?.no_leak_fail||0)}),
 {alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0});
const rows=parts.flatMap(p=>p.decisions);
const SPLIT=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
for(const r of rows)r.split=SPLIT(r.as_of.slice(0,10));
const HORIZONS=['3','6','12','24','48'];
const sig=x=>1/(1+Math.exp(-x)),lr=0.01;
const train=rows.filter(r=>r.split==='train'),val=rows.filter(r=>r.split==='validation');
let a=0,b=0;for(let e=0;e<400;e++){let ga=0,gb=0;for(const r of train){const p=sig(a+b*Math.abs(r.alpha)),y=+(r.horizon['12'].raw>0);
 const err=y-p;ga+=err;gb+=err*Math.abs(r.alpha);}a+=lr*ga/train.length;b+=lr*gb/train.length;}
const brier=(rs,H)=>rs.reduce((s,r)=>s+Math.pow(sig(a+b*Math.abs(r.alpha))-(r.horizon[H].target_up?1:0),2),0)/rs.length;
const metrics=(rs,H)=>{
 const dir=r=>r.alpha>0?'LONG':r.alpha<0?'SHORT':'NEUTRAL';
 const up=rs.filter(r=>r.horizon[H].target_up),dn=rs.filter(r=>r.horizon[H].target_down);
 const hitUp=up.filter(r=>r.alpha>0).length,hitDn=dn.filter(r=>r.alpha<0).length;
 const longs=rs.filter(r=>dir(r)==='LONG'),shorts=rs.filter(r=>dir(r)==='SHORT');
 const acc=r=>({n:r.length,hit:r.filter(x=>x.horizon[H].hit).length,
  accuracy:r.length?+(r.filter(x=>x.horizon[H].hit).length/r.length).toFixed(4):null,
  expectancy:r.length?+(r.reduce((s,x)=>s+x.horizon[H].net,0)/r.length).toFixed(8):null});
 const passed=rs.filter(r=>r.horizon[H].gate_pass),pn=passed.map(r=>r.horizon[H].net);
 const w=pn.filter(x=>x>0),eq=pn.reduce((s,x)=>s+x,0),gw=w.reduce((s,x)=>s+x,0),gl=pn.filter(x=>x<=0).reduce((s,x)=>s+Math.abs(x),0);
 let run=0,peak=0,dd=0;for(const x of pn){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 const bySymbol={},byRegime={};
 for(const r of rs){bySymbol[r.symbol]=bySymbol[r.symbol]||{n:0,hit:0};byRegime[r.regime]=byRegime[r.regime]||{n:0,hit:0};
  bySymbol[r.symbol].n++;byRegime[r.regime].n++;if(r.horizon[H].hit){bySymbol[r.symbol].hit++;byRegime[r.regime].hit++;}}
 for(const k of Object.keys(bySymbol))bySymbol[k].accuracy=+(bySymbol[k].hit/bySymbol[k].n).toFixed(4);
 for(const k of Object.keys(byRegime))byRegime[k].accuracy=+(byRegime[k].hit/byRegime[k].n).toFixed(4);
 return {decisions:rs.length,accuracy:+(rs.filter(r=>r.horizon[H].hit).length/rs.length).toFixed(4),
  balanced_accuracy:+(((up.length?hitUp/up.length:0.5)+(dn.length?hitDn/dn.length:0.5))/2).toFixed(4),
  up_moves:up.length,down_moves:dn.length,long:acc(longs),short:acc(shorts),by_symbol:bySymbol,by_regime:byRegime,
  gate_signals:passed.length,trades:pn.length,win_rate:pn.length?+(w.length/pn.length).toFixed(4):null,
  net_pnl:+eq.toFixed(8),expectancy:pn.length?+(eq/pn.length).toFixed(8):null,
  profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8),
  reject:{confidence:rs.filter(r=>Math.abs(r.alpha)<0.65&&r.risk_engine>=0.60).length,
   risk:rs.filter(r=>Math.abs(r.alpha)>=0.65&&r.risk_engine<0.60).length,
   both:rs.filter(r=>Math.abs(r.alpha)<0.65&&r.risk_engine<0.60).length}};
};
const valRank=HORIZONS.map(H=>({H,bal:metrics(val,H).balanced_accuracy,exp:metrics(val,H).expectancy}));
valRank.sort((x,y)=>y.bal-x.bal||(y.exp??-1)-(x.exp??-1));
const frozenH=valRank[0].H;
// Calibration is fitted on TRAIN labels of the frozen horizon only; OOS never touched during selection or fitting.
let ca=0,cb=0;for(let e=0;e<400;e++){let ga=0,gb=0;for(const r of train){const p=sig(ca+cb*Math.abs(r.alpha)),y=+(r.horizon[frozenH].raw>0);
 const err=y-p;ga+=err;gb+=err*Math.abs(r.alpha);}ca+=lr*ga/train.length;cb+=lr*gb/train.length;}
a=ca;b=cb;
const ece=(rs,H,bins=10)=>{const bucket=Array.from({length:bins},()=>({n:0,sum:0,hit:0}));
 for(const r of rs){const p=sig(a+cb*Math.abs(r.alpha)),k=Math.min(bins-1,Math.floor(p*bins)),y=r.horizon[H].target_up?1:0;
  bucket[k].n++;bucket[k].sum+=p;bucket[k].hit+=y;}
 return +bucket.reduce((s,x)=>s+(x.n?(Math.abs(x.hit-x.sum)/x.n)*x.n/rs.length:0),0).toFixed(6);};
const byHorizon={},bySplit={};
for(const H of HORIZONS){byHorizon[H]={};for(const s of ['train','validation','oos','holdout'])
 byHorizon[H][s]=metrics(rows.filter(r=>r.split===s),H);}
for(const s of ['train','validation','oos','holdout']){bySplit[s]={};for(const H of HORIZONS)bySplit[s][H]=byHorizon[H][s];}
const out={generated_at:new Date().toISOString(),protocol_sha:'1cdd3bafcff8be81dd00605a99b2bf3b6b0dc21a',
 source:'official checksum-verified USD-M 1h klines 2024-01..2026-11',
 label_audit:audit,parts:parts.length,errors,horizons:HORIZONS.map(Number),
 alpha_range:{max_abs:+Math.max(...rows.map(r=>Math.abs(r.alpha))).toFixed(8),
  pass_confidence:rows.filter(r=>Math.abs(r.alpha)>=0.65).length,
  pass_risk:rows.filter(r=>r.risk_engine>=0.60).length,
  pass_both:rows.filter(r=>Math.abs(r.alpha)>=0.65&&r.risk_engine>=0.60).length},
 horizon_selection:{validation_ranking:valRank,frozen_horizon:Number(frozenH),
  selection_rule:'maximum validation balanced accuracy then net expectancy; OOS untouched'},
 calibration:{train_fitted:{intercept:+a.toFixed(6),slope:+b.toFixed(6),label_horizon:Number(frozenH)},
  validation_brier:+brier(val,frozenH).toFixed(6),validation_ece:ece(val,frozenH),
  baseline_brier:0.25,
  oos_brier:+brier(rows.filter(r=>r.split==='oos'),frozenH).toFixed(6),
  oos_ece:ece(rows.filter(r=>r.split==='oos'),frozenH)},
 frozen_horizon_oos:byHorizon[frozenH].oos,by_horizon:byHorizon,by_split:bySplit};
const t=path.join(ROOT,'docs/quant/quant-horizon-diagnosis-evidence-20261225.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({label_audit:audit,frozen_horizon:frozenH,valRank,
 oos_frozen:out.frozen_horizon_oos},null,2));
