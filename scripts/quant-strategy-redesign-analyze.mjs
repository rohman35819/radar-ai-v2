#!/usr/bin/env node
/** RCC-1 two-phase analysis: freeze risk/calibration on TRAIN, single OOS evaluation vs permanent baseline. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.RCC_OUT_DIR,PHASE=process.argv[2];
if(!OUT||!['freeze','evaluate'].includes(PHASE))throw new Error('RCC_OUT_DIR and phase freeze|evaluate required');
const REG_SHA='1610c5ed339cdde1879753c58d327937d9fdb2b9';
const BASE_SHA='72c228b7885fe28fa48afc0da44a72e3ebc4de53';
const parts=fs.readdirSync(path.join(OUT,'parts')).filter(f=>f.endsWith('.json'))
 .map(f=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',f),'utf8')));
const errs=parts.filter(p=>p.error).map(p=>({sym:p.sym,month:p.month,error:p.error}));
if(errs.length)throw new Error('PART_ERRORS:'+JSON.stringify(errs));
const checks=parts.reduce((a,p)=>({alignment_ok:a.alignment_ok+(p.checks?.alignment_ok||0),
 alignment_fail:a.alignment_fail+(p.checks?.alignment_fail||0),
 no_leak_ok:a.no_leak_ok+(p.checks?.no_leak_ok||0),no_leak_fail:a.no_leak_fail+(p.checks?.no_leak_fail||0)}),
 {alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0});
if(checks.alignment_fail||checks.no_leak_fail)throw new Error('LEAKAGE_OR_ALIGNMENT_VIOLATION');
const rows=parts.flatMap(p=>p.decisions);
const day=r=>r.as_of.slice(0,10);
const SPLIT=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
for(const r of rows)r.split=SPLIT(day(r));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:0;
const sd=a=>{if(a.length<2)return 1;const m=mean(a);return Math.sqrt(a.reduce((s,v)=>s+(v-m)**2,0)/a.length);};
const sig=x=>1/(1+Math.exp(-Math.max(-30,Math.min(30,x))));
const auc=(ys,ss)=>{const pairs=ys.map((y,i)=>({y,s:Number.isFinite(ss[i])?ss[i]:0})).sort((a,b)=>a.s-b.s);
 const pos=pairs.filter(p=>p.y===1).length,neg=pairs.length-pos;if(!pos||!neg)return null;
 let rp=0,i=0;while(i<pairs.length){let j=i;while(j<pairs.length&&pairs[j].s===pairs[i].s)j++;
  const avg=(i+1+j)/2;for(let k=i;k<j;k++)if(pairs[k].y===1)rp+=avg;i=j;}
 return +((rp-pos*(pos+1)/2)/(pos*neg)).toFixed(6);};
const rk=['r_vol','r_dd','r_volshock'];
const stats=Object.fromEntries(rk.map(k=>{const v=rows.filter(r=>r.split==='train').map(r=>r.risk[k]);
 return [k,{mu:mean(v),sd:Math.max(sd(v),1e-9)}];}));
const Xr=rows.filter(r=>r.split==='train').map(r=>rk.map(k=>(r.risk[k]-stats[k].mu)/stats[k].sd));
const Yr=rows.filter(r=>r.split==='train').map(r=>r.horizon[12].raw<0?1:0);
let w=new Array(rk.length).fill(0),b=0;
for(let e=0;e<400;e++){const g=new Array(rk.length).fill(0);let gb=0;
 for(let i=0;i<Xr.length;i++){const err=Yr[i]-sig(b+w.reduce((s,v,j)=>s+v*Xr[i][j],0));gb+=err;
  for(let j=0;j<rk.length;j++)g[j]+=err*Xr[i][j];}
 b+=0.05*gb/Xr.length;for(let j=0;j<rk.length;j++)w[j]+=0.05*g[j]/Xr.length;}
const adverse=r=>sig(b+rk.reduce((s,k,j)=>s+((r.risk[k]-stats[k].mu)/stats[k].sd)*w[j],0));
const riskStrength=r=>1-adverse(r);
const funnel=rs=>({n:rs.length,trend:rs.filter(r=>r.regime==='TREND').length,
 agree:rs.filter(r=>r.evidence.agree).length,h4_align:rs.filter(r=>r.evidence.h4_align).length,
 active:rs.filter(r=>r.S_raw!==0).length,max_abs_S:+Math.max(...rs.map(r=>Math.abs(r.S_raw))).toFixed(6),
 max_abs_A0:+Math.max(...rs.map(r=>Math.abs(r.alpha0))).toFixed(6)});
const metrics=(rs,field,cost)=>{
 const score=r=>r[field],ys=rs.map(r=>r.horizon[12].target_up?1:0),sc=rs.map(score);
 const hit0=rs.map(r=>r.horizon[12].hit0);
 const pn=[],pathPn=[];let passes=0,cRej=0,rRej=0,bRej=0;const bySym={},byReg={};
 for(let i=0;i<rs.length;i++){const r=rs[i],d=Math.sign(sc[i]);
  bySym[r.symbol]=bySym[r.symbol]||{n:0,hit0:0};byReg[r.regime]=byReg[r.regime]||{n:0,hit0:0};
  bySym[r.symbol].n++;byReg[r.regime].n++;if(hit0[i]){bySym[r.symbol].hit0++;byReg[r.regime].hit0++;}
  const cp=Math.abs(sc[i])>=0.65,rp=riskStrength(r)>=0.60;
  if(d===0)continue;
  const net=d*r.horizon[12].raw-cost.fee-cost.fund;
  if(cp&&rp){passes++;pn.push(net);pathPn.push(r.payoff.net_path-(cost.fee-0.0006)-(cost.fund-0.0004));}
  else if(!cp&&rp)cRej++;else if(cp&&!rp)rRej++;else bRej++;}
 const avg=mean(pn),st=sd(pn),tstat=pn.length>1&&st>0?avg/(st/Math.sqrt(pn.length)):null;
 const mx=pn.length?Math.max(...pn):null;
 const wins=pathPn.filter(x=>x>0),loss=pathPn.filter(x=>x<=0);
 const gw=wins.reduce((s,x)=>s+x,0),gl=loss.reduce((s,x)=>s+Math.abs(x),0);
 let run=0,peak=0,dd=0;for(const x of pn){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 for(const k of Object.keys(bySym))bySym[k].baseline_accuracy=+(bySym[k].hit0/bySym[k].n).toFixed(4);
 for(const k of Object.keys(byReg))byReg[k].baseline_accuracy=+(byReg[k].hit0/byReg[k].n).toFixed(4);
 return {n:rs.length,gate_auc:auc(ys,sc),baseline_auc:auc(ys,rs.map(r=>r.alpha0)),
  baseline_accuracy:+(hit0.filter(Boolean).length/rs.length).toFixed(4),
  gate_signals:passes,expectancy:pn.length?+avg.toFixed(8):null,
  t_stat:tstat===null?null:+tstat.toFixed(4),
  expectancy_excluding_max:mx===null?null:+mean(pn.filter(x=>x!==mx)).toFixed(8),
  max_single:mx===null?null:+mx.toFixed(8),max_drawdown:+dd.toFixed(8),
  path_expectancy:pathPn.length?+mean(pathPn).toFixed(8):null,
  path_win_rate:pathPn.length?+(wins.length/pathPn.length).toFixed(4):null,
  path_profit_factor:gl>0?+(gw/gl).toFixed(4):null,
  by_symbol:bySym,by_regime:byReg,reject:{confidence:cRej,risk:rRej,both:bRej}};
};
const COST={fee:0.0006,fund:0.0001/3*12},PARITY={fee:0.0010,fund:0.0001/3*12};
if(PHASE==='freeze'){
 const tr=rows.filter(r=>r.split==='train'),va=rows.filter(r=>r.split==='validation');
 let ca=0,cb=0;for(let e=0;e<400;e++){let ga=0,gb=0;
  for(const r of tr){const p=sig(ca+cb*Math.abs(r.S_raw)),y=r.horizon[12].target_up?1:0,err=y-p;
   ga+=err;gb+=err*Math.abs(r.S_raw);}
  ca+=0.01*ga/tr.length;cb+=0.01*gb/tr.length;}
 const calib=rs=>{let brier=0;const bins=Array.from({length:10},()=>({n:0,s:0,h:0}));
  for(const r of rs){const p=sig(ca+cb*Math.abs(r.S_raw)),y=r.horizon[12].target_up?1:0;
   brier+=(y-p)**2;const k=Math.min(9,Math.floor(p*10));bins[k].n++;bins[k].s+=p;bins[k].h+=y;}
  return {brier:+(brier/rs.length).toFixed(6),
   ece:+bins.reduce((s,x)=>s+(x.n?Math.abs(x.h-x.s)/rs.length:0),0).toFixed(6)};};
 const frozen={registration_commit:REG_SHA,baseline_commit:BASE_SHA,frozen_at:new Date().toISOString(),
  parts:parts.length,checks,rows:rows.length,risk:{keys:rk,weights:w.map(x=>+x.toFixed(6)),intercept:+b.toFixed(6),stats},
  calibration:{train_fitted:{intercept:+ca.toFixed(6),slope:+cb.toFixed(6)},
   validation:calib(va),baseline_brier:0.25},
  validation:{rcc:metrics(va,'S_raw',COST),baseline:metrics(va,'alpha0',COST),funnel:funnel(va)},
  train:{rcc:metrics(tr,'S_raw',COST),baseline:metrics(tr,'alpha0',COST),funnel:funnel(tr)}};
 const t=path.join(ROOT,'docs/quant/quant-strategy-redesign-frozen-20261226.json');
 fs.writeFileSync(t+'.tmp',JSON.stringify(frozen,null,2)+'\n');fs.renameSync(t+'.tmp',t);
 console.log(JSON.stringify({phase:'freeze',train:frozen.train.rcc,validation:frozen.validation.rcc,
  val_baseline:frozen.validation.baseline,funnel:frozen.validation.funnel},null,2));
}else{
 const f=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-frozen-20261226.json'),'utf8'));
 if(f.registration_commit!==REG_SHA)throw new Error('REGISTRATION_MISMATCH');
 const slices={};for(const s of ['train','validation','oos','holdout'])slices[s]=rows.filter(r=>r.split===s);
 const M={};
 for(const s of ['train','validation','oos','holdout'])M[s]={rcc:metrics(slices[s],'S_raw',COST),
  rcc_parity:metrics(slices[s],'S_raw',PARITY),baseline:metrics(slices[s],'alpha0',COST),
  baseline_parity:metrics(slices[s],'alpha0',PARITY),funnel:funnel(slices[s])};
 const riskOOS=auc(slices.oos.map(r=>r.horizon[12].raw<0?1:0),slices.oos.map(adverse));
 const v=M.validation.rcc,b=M.validation.baseline,o=M.oos.rcc,oPar=M.oos.rcc_parity;
 const veto=[];
 if(!(v.gate_auc>b.gate_auc))veto.push('validation_auc_not_above_baseline');
 if(!(f.validation.funnel.active>0))veto.push('no_validation_active_signals');
 if(o.gate_signals<10)veto.push('oos_gate_signals_below_10');
 if(o.gate_signals>0){
  if(!(o.expectancy>0&&oPar.expectancy>0))veto.push('expectancy_nonpositive_under_costs');
  if(!(o.t_stat!==null&&o.t_stat>=2))veto.push('oos_t_stat_below_2');
  if(!(o.expectancy_excluding_max>0))veto.push('positive_expectancy_depends_on_single_outlier');
  if(!(o.path_win_rate>=0.50&&o.path_profit_factor>=1.2))veto.push('path_payoff_criteria_failed');
 }
 if(!(riskOOS>=0.55))veto.push('independent_risk_oos_auc_below_0.55');
 const cls=veto.length===0?'ALPHA_DISCOVERED':(o.gate_signals>0&&o.expectancy>0?'EXPERIMENT_INCONCLUSIVE':'NO-GO');
 const out={generated_at:new Date().toISOString(),registration_commit:REG_SHA,
  registration_file_sha256:'7922787cc849556da06e02058532b2f31d867a4e27b0e0744c414a9417f6015a',
  baseline_commit:BASE_SHA,frozen:f,checks,metrics:M,independent_risk_adverse_oos_auc:riskOOS,
  robustness_veto:veto,classification:cls,production_eligible:false,paper_trading:'BLOCKED',
  survivorship:'BTC/ETH/SOL survivors only; delisted-aware cohort not covered',
  cost_model:'fee+slippage 0.0006 + funding 0.0004 (paper parity 0.0010 + 0.0004)'};
 const t=path.join(ROOT,'docs/quant/quant-strategy-redesign-evidence-20261226.json');
 fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
 console.log(JSON.stringify({phase:'evaluate',classification:cls,veto,
  validation:summarize(M.validation.rcc),validation_baseline:summarize(M.validation.baseline),
  oos:summarize(M.oos.rcc),oos_baseline:summarize(M.oos.baseline),riskOOS},null,2));
}
function summarize(m){return {gate_auc:m.gate_auc,baseline_auc:m.baseline_auc,baseline_accuracy:m.baseline_accuracy,
 gate_signals:m.gate_signals,expectancy:m.expectancy,t_stat:m.t_stat,expectancy_excluding_max:m.expectancy_excluding_max,
 path_expectancy:m.path_expectancy,path_win_rate:m.path_win_rate,path_profit_factor:m.path_profit_factor,max_drawdown:m.max_drawdown};}
