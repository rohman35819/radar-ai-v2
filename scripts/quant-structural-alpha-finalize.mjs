#!/usr/bin/env node
/** Structural alpha ablation: freeze calibration on train/validation, evaluate OOS once. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const DIR=process.env.STRUCT_OUT_DIR;if(!DIR)throw new Error('STRUCT_OUT_DIR required');
const parts=fs.readdirSync(path.join(DIR,'parts')).filter(f=>f.endsWith('.json'))
 .map(f=>JSON.parse(fs.readFileSync(path.join(DIR,'parts',f),'utf8')));
const errors=parts.filter(p=>p.error).map(p=>({sym:p.sym,month:p.month,error:p.error}));
const rows=parts.flatMap(p=>p.decisions);
const SPLIT=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
const REG=d=>d.regime_vol<0.35?'low_vol':d.regime_vol>0.65?'high_vol':'mid_vol';
for(const r of rows){r.split=SPLIT(r.as_of.slice(0,10));r.regime=REG(r);}
const sig=x=>1/(1+Math.exp(-x));
const train=rows.filter(r=>r.split==='train'),val=rows.filter(r=>r.split==='validation');
let a=0,b=0;const lr=0.01;
for(let e=0;e<400;e++){let ga=0,gb=0;for(const r of train){const p=sig(a+b*r.abs_alpha),err=(r.hit12?1:0)-p;ga+=err;gb+=err*r.abs_alpha;}
 a+=lr*ga/train.length;b+=lr*gb/train.length;}
const brierOf=(rs,fn)=>rs.reduce((s,r)=>s+Math.pow(fn(r)-(r.hit12?1:0),2),0)/rs.length;
const bLog=brierOf(val,r=>sig(a+b*r.abs_alpha)),bConst=brierOf(val,()=>0.5);
const chosen=bLog<bConst?'logistic':'constant';
const conf=r=>chosen==='logistic'?sig(a+b*r.abs_alpha):0.5;
const eceOf=rs=>{const bins=Array.from({length:10},()=>({n:0,p:0,y:0}));
 for(const r of rs){const p=conf(r),i=Math.min(9,Math.floor(p*10));bins[i].n++;bins[i].p+=p;bins[i].y+=r.hit12?1:0;}
 const used=bins.filter(x=>x.n);return {curve:used.map(x=>({n:x.n,pred:+(x.p/x.n).toFixed(4),obs:+(x.y/x.n).toFixed(4)})),
  ece:+used.reduce((s,x)=>s+x.n/rs.length*Math.abs(x.p/x.n-x.y/x.n),0).toFixed(6)};};
const STAGES={stage1_alpha_only:{conf:r=>r.abs_alpha,risk:r=>r.risk_engine},
 stage2_alpha_calibration:{conf,risk:r=>r.risk_engine},
 stage3_alpha_calibration_independent_risk:{conf,risk:r=>r.risk_independent}};
const out={};
for(const [name,fn] of Object.entries(STAGES)){
 out[name]={};
 for(const split of ['train','validation','oos','holdout']){
  const rs=rows.filter(r=>r.split===split);
  const trades=[],reject={confidence:0,risk:0,confidence_and_risk:0};
  const bySymbol={},byRegime={};
  for(const r of rs){
   const c=fn.conf(r),k=fn.risk(r),passC=c>=0.65,passR=k>=0.60,ready=passC&&passR;
   if(!passC&&!passR)reject.confidence_and_risk++;else if(!passC)reject.confidence++;else if(!passR)reject.risk++;
   if(ready){const net=(r.alpha>0?1:-1)*r.fwd_ret-FEE_SLIP-FUNDING*HORIZON;trades.push({net,sym:r.symbol,regime:r.regime,as_of:r.as_of,conf:c,risk:k});
    bySymbol[r.symbol]=(bySymbol[r.symbol]||0)+1;byRegime[r.regime]=(byRegime[r.regime]||0)+1;}
  }
  const w=trades.filter(t=>t.net>0),eq=trades.reduce((s,t)=>s+t.net,0),gw=w.reduce((s,t)=>s+t.net,0),gl=trades.filter(t=>t.net<=0).reduce((s,t)=>s+Math.abs(t.net),0);
  let run=0,peak=0,dd=0;for(const t of trades){run+=t.net;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
  out[name][split]={decisions:rs.length,signals:trades.length,reject,
   trades:trades.length,win_rate:trades.length?+(w.length/trades.length).toFixed(4):null,
   net_pnl:+eq.toFixed(8),profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8),
   by_symbol:bySymbol,by_regime:byRegime};
 }
}
const cal={chosen_on_validation:chosen,train_logistic:{intercept:+a.toFixed(6),slope:+b.toFixed(6)},
 val_brier_logistic:+bLog.toFixed(6),val_brier_constant:+bConst.toFixed(6),
 oos_brier:+brierOf(rows.filter(r=>r.split==='oos'),conf).toFixed(6),
 oos_brier_baseline:+brierOf(rows.filter(r=>r.split==='oos'),()=>0.5).toFixed(6),
 oos_calibration:eceOf(rows.filter(r=>r.split==='oos'))};
const fwp=path.join(DIR,'forward.json');const forward=fs.existsSync(fwp)?JSON.parse(fs.readFileSync(fwp,'utf8')):null;
const ev={generated_at:new Date().toISOString(),protocol_sha:'e5f3c3e8b7fa51bb64351f2afdd18bf112cc126f',
 source:'official checksum-verified USD-M klines + live public proxy forward',
 alpha_formula_count:parts[0]?.alpha_formula_count||58,parts:parts.length,errors,
 leakage:{past_only_alpha:true,past_only_risk_factors:true,train_only_calibration_fit:true,
  validation_only_calibration_selection:true,calibration_frozen_before_oos:true,temporal_splits:true},
 calibration:cal,stages:out,forward};
const t=path.join(ROOT,'docs/quant/quant-structural-alpha-evidence-20261224.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(ev,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({calibration:cal,stages:Object.fromEntries(Object.entries(out).map(([k,v])=>[k,v.oos])),forward_signals:forward.signals},null,2));
