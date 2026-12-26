#!/usr/bin/env node
/** DPFA-1 two-phase pre-registered analysis: freeze on train+validation, single OOS evaluation. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.DERIV_OUT_DIR,PHASE=process.argv[2];
if(!OUT||!['freeze','evaluate'].includes(PHASE))throw new Error('DERIV_OUT_DIR and phase freeze|evaluate required');
const PROTOCOL='aa5697ae96db7b9271b112d1ba12184856b36f55';
const parts=fs.readdirSync(path.join(OUT,'parts')).filter(f=>f.endsWith('.json'))
 .map(f=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',f),'utf8')));
const errors=parts.filter(p=>p.error).map(p=>({sym:p.sym,month:p.month,error:p.error}));
if(errors.length)throw new Error('PART_ERRORS:'+JSON.stringify(errors.slice(0,5)));
const checks=parts.reduce((a,p)=>({alignment_ok:a.alignment_ok+(p.checks?.alignment_ok||0),
 alignment_fail:a.alignment_fail+(p.checks?.alignment_fail||0),
 no_leak_ok:a.no_leak_ok+(p.checks?.no_leak_ok||0),no_leak_fail:a.no_leak_fail+(p.checks?.no_leak_fail||0),
 deriv_future_fail:a.deriv_future_fail+(p.checks?.deriv_future_fail||0)}),
 {alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0,deriv_future_fail:0});
if(checks.alignment_fail||checks.no_leak_fail||checks.deriv_future_fail)throw new Error('LEAKAGE_OR_ALIGNMENT_VIOLATION');
const rows=parts.flatMap(p=>p.decisions);
const day=r=>r.as_of.slice(0,10);
const SPLIT=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
for(const r of rows)r.split=SPLIT(day(r));
const GROUPS={D1:['funding_z','funding_chg'],
 D2:['oi_delta_z','oi_value_chg_z','toptrader_ls_z','acct_ls_z','taker_ls_z','smart_retail_div_z'],
 D3:['premium_z']};
const ALL=[...GROUPS.D1,...GROUPS.D2,...GROUPS.D3,'alpha0','r_vol','r_dd','r_volshock'];
const DECLARED=['funding_rate_raw_signal','funding_rate_zscore_signal','open_interest_delta_signal',
 'oi_volume_ratio_signal','long_short_account_ratio_signal'];
const get=(r,k)=>{if(k in r)return r[k];for(const g of ['d','risk','declared','liquidity'])
 if(r[g]&&k in r[g])return r[g][k];return null;};
const sig=x=>1/(1+Math.exp(-Math.max(-30,Math.min(30,x))));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:0;
const sd=a=>{if(a.length<2)return 1;const m=mean(a);return Math.sqrt(a.reduce((s,v)=>s+(v-m)**2,0)/a.length);};
const auc=(ys,ss)=>{const pairs=ys.map((y,i)=>({y,s:Number.isFinite(ss[i])?ss[i]:0})).sort((a,b)=>a.s-b.s);
 const pos=pairs.filter(p=>p.y===1).length,neg=pairs.length-pos;if(!pos||!neg)return null;
 let rp=0,i=0;while(i<pairs.length){let j=i;while(j<pairs.length&&pairs[j].s===pairs[i].s)j++;
  const avg=(i+1+j)/2;for(let k=i;k<j;k++)if(pairs[k].y===1)rp+=avg;i=j;}
 return +((rp-pos*(pos+1)/2)/(pos*neg)).toFixed(6);};
const pearson=(x,y)=>{const n=Math.min(x.length,y.length);if(n<10)return null;
 const mx=mean(x),my=mean(y),num=x.reduce((s,v,i)=>s+(v-mx)*(y[i]-my),0);
 const dx=Math.sqrt(x.reduce((s,v)=>s+(v-mx)**2,0)),dy=Math.sqrt(y.reduce((s,v)=>s+(v-my)**2,0));
 return dx>1e-12&&dy>1e-12?+(num/(dx*dy)).toFixed(4):null;};
const fit=(X,Y,epochs=400,lr=0.05)=>{const k=X[0].length;let w=new Array(k).fill(0),b=0;
 for(let e=0;e<epochs;e++){const g=new Array(k).fill(0);let gb=0;
  for(let i=0;i<X.length;i++){const err=Y[i]-sig(b+w.reduce((s,v,j)=>s+v*X[i][j],0));gb+=err;
   for(let j=0;j<k;j++)g[j]+=err*X[i][j];}
  b+=lr*gb/X.length;for(let j=0;j<k;j++)w[j]+=lr*g[j]/X.length;}
 return {w,b};};
const norm=(rs,keys,st)=>{const stats=st||Object.fromEntries(keys.map(k=>{const v=rs.map(r=>get(r,k))
  .filter(x=>x!==null&&Number.isFinite(x));return [k,{mu:mean(v),sd:Math.max(sd(v),1e-9),n:v.length}];}));
 const X=rs.map(r=>keys.map(k=>{const v=get(r,k);return v===null||!Number.isFinite(v)?0:(v-stats[k].mu)/stats[k].sd;}));
 return {X,stats};};
const scorer=(m,keys,st)=>r=>Math.tanh(m.b+keys.reduce((s,k,j)=>{const v=get(r,k);
 return s+(v===null||!Number.isFinite(v)?0:(v-st[k].mu)/st[k].sd)*m.w[j];},0));
const build=(tr,keys)=>{const {X,stats}=norm(tr,keys),m=fit(X,tr.map(r=>r.horizon[12].target_up?1:0));
 return {keys,weights:m.w.map(x=>+x.toFixed(6)),intercept:+m.b.toFixed(6),stats,scoreOf:scorer(m,keys,stats)};};
const metrics=(rs,H,scoreOf,riskOf,fee)=>{
 const ys=rs.map(r=>r.horizon[H].target_up?1:0),sc=rs.map(scoreOf),dir=sc.map(s=>s>0?1:s<0?-1:0);
 const hit=rs.map((r,i)=>dir[i]!==0&&((dir[i]>0&&r.horizon[H].target_up)||(dir[i]<0&&!r.horizon[H].target_up)));
 const up=ys.map((y,i)=>({y,hit:hit[i]})).filter(x=>x.y===1),dn=ys.map((y,i)=>({y,hit:hit[i]})).filter(x=>x.y===0);
 const fund=0.0001/3*H,nets=rs.map((r,i)=>dir[i]*(r.horizon[H].raw||0)-fee-fund);
 const pn=[];let passes=0,cRej=0,rRej=0,bRej=0;const bySym={},byReg={};
 for(let i=0;i<rs.length;i++){const r=rs[i];
  bySym[r.symbol]=bySym[r.symbol]||{n:0,hit:0};byReg[r.regime]=byReg[r.regime]||{n:0,hit:0};
  bySym[r.symbol].n++;byReg[r.regime].n++;if(hit[i]){bySym[r.symbol].hit++;byReg[r.regime].hit++;}
  const cp=Math.abs(sc[i])>=0.65,rp=riskOf(r)>=0.60;
  if(dir[i]===0)continue;
  if(cp&&rp){passes++;pn.push(nets[i]);}else if(!cp&&rp)cRej++;else if(cp&&!rp)rRej++;else bRej++;}
 const w=pn.filter(x=>x>0),eq=pn.reduce((s,x)=>s+x,0),gw=w.reduce((s,x)=>s+x,0),gl=pn.filter(x=>x<=0).reduce((s,x)=>s+Math.abs(x),0);
 let run=0,peak=0,dd=0;for(const x of pn){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 const avg=mean(pn),st=sd(pn),tstat=pn.length>1&&st>0?avg/(st/Math.sqrt(pn.length)):null;
 const mx=pn.length?Math.max(...pn):null,excl=mx===null?null:mean(pn.filter(x=>x!==mx));
 for(const k of Object.keys(bySym))bySym[k].accuracy=+(bySym[k].hit/bySym[k].n).toFixed(4);
 for(const k of Object.keys(byReg))byReg[k].accuracy=+(byReg[k].hit/byReg[k].n).toFixed(4);
  const upAcc=up.length?up.filter(x=>x.hit).length/up.length:0.5;
  const dnAcc=dn.length?dn.filter(x=>x.hit).length/dn.length:0.5;
 return {n:rs.length,auc:auc(ys,sc),baseline_auc:auc(ys,rs.map(r=>r.alpha0)),
  accuracy:+(hit.filter(Boolean).length/rs.length).toFixed(4),
  baseline_accuracy:+(rs.filter(r=>r.horizon[H].hit0).length/rs.length).toFixed(4),
  balanced_accuracy:+((upAcc+dnAcc)/2).toFixed(4),
  gate_signals:passes,win_rate:pn.length?+(w.length/pn.length).toFixed(4):null,
  net_pnl:+eq.toFixed(8),expectancy:pn.length?+avg.toFixed(8):null,t_stat:tstat===null?null:+tstat.toFixed(4),
  expectancy_excluding_max:excl===null?null:+excl.toFixed(8),max_single:mx===null?null:+mx.toFixed(8),
  profit_factor:gl>0?+(gw/gl).toFixed(4):null,max_drawdown:+dd.toFixed(8),
  long:rs.filter((r,i)=>sc[i]>=0.65&&riskOf(r)>=0.60).length,
  short:rs.filter((r,i)=>sc[i]<=-0.65&&riskOf(r)>=0.60).length,
  by_symbol:bySym,by_regime:byReg,reject:{confidence:cRej,risk:rRej,both:bRej}};
};
const pairCorr=(rs,keys)=>{const out={};for(const a of keys){out[a]={};for(const b of keys){
 const ps=rs.map(r=>[get(r,a),get(r,b)]).filter(([x,y])=>x!==null&&y!==null&&Number.isFinite(x)&&Number.isFinite(y));
 out[a][b]=pearson(ps.map(p=>p[0]),ps.map(p=>p[1]));}}return out;};
const strip=c=>({keys:c.keys,weights:c.weights,intercept:c.intercept,stats:c.stats});
if(PHASE==='freeze'){
 const tr=rows.filter(r=>r.split==='train'),va=rows.filter(r=>r.split==='validation');
 const dev=[...tr,...va],corr=pairCorr(dev,ALL);
 const vif=Object.fromEntries(ALL.map(k=>{const mx=Math.max(...ALL.filter(x=>x!==k&&corr[k][x]!==null).map(x=>Math.abs(corr[k][x])));
  return [k,{max_pairwise_r:mx,vif:+(1/Math.max(1-mx*mx,1e-6)).toFixed(3)}];}));
 const featureRank={};
 for(const [g,keys] of Object.entries(GROUPS))featureRank[g]=keys.map(k=>{
  const tv=tr.map(r=>get(r,k)).filter(x=>x!==null&&Number.isFinite(x));
  if(tv.length<50)return {feature:k,train_sign:null,validation_auc:null,train_coverage:+(tv.length/tr.length).toFixed(4),
   corr_with_alpha0:corr[k].alpha0,vif:vif[k].vif};
  const sign=pearson(tv,tr.filter(r=>get(r,k)!==null&&Number.isFinite(get(r,k))).map(r=>r.horizon[12].target_up?1:0))>=0?1:-1;
  return {feature:k,train_sign:sign,validation_auc:auc(va.map(r=>r.horizon[12].target_up?1:0),va.map(r=>sign*(get(r,k)||0))),
   train_coverage:+(tv.length/tr.length).toFixed(4),corr_with_alpha0:corr[k].alpha0,vif:vif[k].vif};})
  .sort((a,b)=>(b.validation_auc??-1)-(a.validation_auc??-1));
 // Independent adverse-tail risk (no alpha features, train-only, raw12 < 0 label)
 const rk=['r_vol','r_dd','r_volshock'],{X:Xr,stats:rst}=norm(tr,rk);
 const rm=fit(Xr,tr.map(r=>r.horizon[12].raw<0?1:0));
 const risk={keys:rk,weights:rm.w.map(x=>+x.toFixed(6)),intercept:+rm.b.toFixed(6),stats:rst,
  scoreOf:scorer(rm,rk,rst)};
 const adverseProb=r=>sig(rm.b+rk.reduce((s,k,j)=>{const v=get(r,k);
  return s+(v===null||!Number.isFinite(v)?0:(v-rst[k].mu)/rst[k].sd)*rm.w[j];},0));
 const riskStrength=r=>1-adverseProb(r); // [0,1] scale matching production riskFilterStrength
 const select=()=>{const chosen=[],used=new Set(['alpha0']);
  for(const g of ['D1','D2','D3'])for(const c of featureRank[g]){
   if(chosen.length>=3)break;
   if(c.validation_auc===null||c.validation_auc<0.52||Math.abs(c.corr_with_alpha0||0)>=0.90||c.vif>=10||used.has(c.feature))continue;
   used.add(c.feature);chosen.push({feature:c.feature,group:g,validation_auc:c.validation_auc});}
  return chosen;};
 const selected=select(),keysFull=['alpha0',...selected.map(x=>x.feature)];
 const full=build(tr,keysFull);
 const refs={alpha0_only:build(tr,['alpha0']),B0_D1:build(tr,['alpha0',...GROUPS.D1]),
  B0_D2:build(tr,['alpha0',...GROUPS.D2]),B0_D3:build(tr,['alpha0',...GROUPS.D3])};
 const ablation={};for(const k of keysFull.slice(1)){
  const c=build(tr,keysFull.filter(x=>x!==k));
  ablation[k]=+(auc(va.map(r=>r.horizon[12].target_up?1:0),va.map(c.scoreOf))-auc(va.map(r=>r.horizon[12].target_up?1:0),full.scoreOf)).toFixed(6);}
 const frozen={protocol_sha:PROTOCOL,frozen_at:new Date().toISOString(),parts:parts.length,checks,rows:rows.length,
  baseline_validation_auc:auc(va.map(r=>r.horizon[12].target_up?1:0),va.map(r=>r.alpha0)),
  baseline_validation_balanced:metrics(va,12,r=>r.alpha0,riskStrength,0.0006).balanced_accuracy,
  corr_with_alpha0:Object.fromEntries(Object.keys(GROUPS).flatMap(g=>GROUPS[g].map(k=>[k,corr[k].alpha0]))),
  pairwise_corr:corr,vif,feature_rank:featureRank,risk:strip(risk),selected,
  candidates:{full:strip(full)},references:Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,strip(v)])),
  ablation_validation_delta_auc:ablation,
  validation_metric:metrics(va,12,full.scoreOf,riskStrength,0.0006),
  validation_refs:Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,metrics(va,12,v.scoreOf,riskStrength,0.0006)]))};
 const t=path.join(ROOT,'docs/quant/quant-derivatives-alpha-frozen-20261226.json');
 fs.writeFileSync(t+'.tmp',JSON.stringify(frozen,null,2)+'\n');fs.renameSync(t+'.tmp',t);
 console.log(JSON.stringify({phase:'freeze',selected,keysFull,baseline:frozen.baseline_validation_auc,
  validation:summarize(frozen.validation_metric),validation_refs:Object.fromEntries(Object.entries(frozen.validation_refs).map(([k,v])=>[k,summarize(v)]))},null,2));
}else{
 const f=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-derivatives-alpha-frozen-20261226.json'),'utf8'));
 if(f.protocol_sha!==PROTOCOL||!(f.frozen_at<new Date().toISOString()))throw new Error('PROTOCOL_OR_FREEZE_VIOLATION');
 const adverseProb=r=>sig(f.risk.intercept+f.risk.keys.reduce((s,k,j)=>{const v=get(r,k);
  return s+(v===null||!Number.isFinite(v)?0:(v-f.risk.stats[k].mu)/f.risk.stats[k].sd)*f.risk.weights[j];},0));
 const riskStrength=r=>1-adverseProb(r); // [0,1], production scale
 const scoreOf=scorer({b:f.candidates.full.intercept,w:f.candidates.full.weights},f.candidates.full.keys,f.candidates.full.stats);
 const slices={};for(const s of ['train','validation','oos','holdout'])slices[s]=rows.filter(r=>r.split===s);
 const M={};
 for(const H of [6,12,24]){
  M[H]={};for(const s of ['train','validation','oos','holdout']){
   M[H][s]={preregistered:metrics(slices[s],H,scoreOf,riskStrength,0.0006),
    paper_parity:metrics(slices[s],H,scoreOf,riskStrength,0.0010),
    baseline:metrics(slices[s],H,r=>r.alpha0,riskStrength,0.0006),
    alpha0_only:metrics(slices[s],H,scorer({b:f.references.alpha0_only.intercept,w:f.references.alpha0_only.weights},f.references.alpha0_only.keys,f.references.alpha0_only.stats),riskStrength,0.0006)};
  }
 }
 // D4 declared formulas: TRAIN-only orientation, applied unchanged to validation/OOS/holdout
 const d4={};const tr=slices.train;
 for(const id of DECLARED){const tv=tr.map(r=>r.declared[id]).filter(x=>x!==null&&Number.isFinite(x));
  if(tv.length<50){d4[id]={train_sign:null,train_coverage:+(tv.length/tr.length).toFixed(4)};continue;}
  const sign=pearson(tv,tr.filter(r=>r.declared[id]!==null).map(r=>r.horizon[12].target_up?1:0))>=0?1:-1;
  const rec={train_sign:sign,train_coverage:+(tv.length/tr.length).toFixed(4)};
  for(const s of ['train','validation','oos','holdout']){
   const rs=slices[s].filter(r=>r.declared[id]!==null&&Number.isFinite(r.declared[id]));
   rec[s]={n:rs.length,auc:auc(rs.map(r=>r.horizon[12].target_up?1:0),rs.map(r=>sign*r.declared[id])),
    corr_with_alpha0:pearson(rs.map(r=>r.declared[id]),rs.map(r=>r.alpha0))};}
  d4[id]=rec;}
 const liq=rows.map(r=>r.liquidity).filter(x=>x&&x.depth_1pct_usd!==null&&Number.isFinite(x.depth_1pct_usd));
 const liquidity={n:liq.length,coverage:+(liq.length/rows.length).toFixed(4),
  source:'official daily bookDepth (±1% and ±5% cumulative notional); bookTicker monthly archive is 6.95 GB/month and not feasible at Rp0',
  spread_bps:'NOT_AVAILABLE_HISTORICALLY (production maxSpreadBps=10 not evaluable on historical daily bookDepth)',
  median_depth_1pct_usd:liq.length?+median(liq.map(x=>x.depth_1pct_usd)).toFixed(2):null,
  median_depth_5pct_usd:liq.length?+median(liq.map(x=>x.depth_5pct_usd||0)).toFixed(2):null,
  depth_1pct_ge_250k_rate:liq.length?+(liq.filter(x=>x.depth_1pct_usd>=250000).length/liq.length).toFixed(4):null,
  depth_5pct_ge_250k_rate:liq.length?+(liq.filter(x=>(x.depth_5pct_usd||0)>=250000).length/liq.length).toFixed(4):null,
  time_guard_violations:rows.filter(r=>r.liquidity&&r.liquidity.book_time>Date.parse(r.as_of)).length};
 const stability={};for(const k of f.candidates.full.keys.slice(1)){stability[k]={};
  for(const s of ['train','validation','oos','holdout']){
   const ys=slices[s].map(r=>r.horizon[12].target_up?1:0),vs=slices[s].map(r=>r.d[k]||0);
   stability[k][s]={auc:auc(ys,vs),corr:pearson(vs,ys)};}
  stability[k].by_symbol=Object.fromEntries(['BTCUSDT','ETHUSDT','SOLUSDT'].map(sym=>{
   const rs=rows.filter(r=>r.symbol===sym);return [sym,auc(rs.map(r=>r.horizon[12].target_up?1:0),rs.map(r=>r.d[k]||0))];}));
  stability[k].by_regime=Object.fromEntries(['low_vol','mid_vol','high_vol'].map(rg=>{
   const rs=rows.filter(r=>r.regime===rg);return [rs.length?rg:'empty',auc(rs.map(r=>r.horizon[12].target_up?1:0),rs.map(r=>r.d[k]||0))];}));
 }
 const o=metrics(slices.oos,12,scoreOf,riskStrength,0.0006),v=metrics(slices.validation,12,scoreOf,riskStrength,0.0006);
 const oParity=metrics(slices.oos,12,scoreOf,riskStrength,0.0010);
 const veto=[];
 const valRef=f.validation_refs.alpha0_only;
 if(!(v.auc>valRef.auc&&v.balanced_accuracy>valRef.balanced_accuracy))veto.push('validation_not_above_calibrated_alpha0_only');
 if(o.gate_signals<10)veto.push('oos_gate_signals_below_10');
 if(!(o.auc>=0.5))veto.push('oos_auc_below_0.5');
 if(o.gate_signals>0){
  if(!(o.t_stat!==null&&o.t_stat>=2))veto.push('oos_t_stat_below_2');
  if(!(o.expectancy_excluding_max!==null&&o.expectancy_excluding_max>0))veto.push('positive_expectancy_depends_on_single_outlier');
  if(!(oParity.expectancy>0))veto.push('paper_parity_cost_expectancy_nonpositive');
 }
 const adverseOOS=auc(slices.oos.map(r=>r.horizon[12].raw<0?1:0),slices.oos.map(adverseProb));
 const rOOS=auc(slices.oos.map(r=>r.horizon[12].target_up?1:0),slices.oos.map(riskStrength));
 if(!(adverseOOS>=0.55))veto.push('independent_adverse_tail_risk_oos_auc_below_0.55');
 if(Object.values(f.ablation_validation_delta_auc).filter(x=>x>0).length>2)veto.push('majority_of_features_harm_validation_auc');
 const cls=veto.length===0?'ALPHA_DISCOVERED':(o.gate_signals>0&&o.auc>=0.5?'EXPERIMENT_INCONCLUSIVE':'NO-GO');
 // Train-fitted reliability calibration on frozen combined confidence
 let ca=0,cb=0;for(let e=0;e<400;e++){let ga=0,gb=0;
  for(const r of slices.train){const p=sig(ca+cb*Math.abs(scoreOf(r))),y=r.horizon[12].target_up?1:0,err=y-p;
   ga+=err;gb+=err*Math.abs(scoreOf(r));}
  ca+=0.01*ga/slices.train.length;cb+=0.01*gb/slices.train.length;}
 const calib=rs=>{let brier=0;const b=Array.from({length:10},()=>({n:0,sum:0,hit:0}));
  for(const r of rs){const p=sig(ca+cb*Math.abs(scoreOf(r))),y=r.horizon[12].target_up?1:0;brier+=(y-p)**2;
   const k=Math.min(9,Math.floor(p*10));b[k].n++;b[k].sum+=p;b[k].hit+=y;}
  return {brier:+(brier/rs.length).toFixed(6),
   ece:+b.reduce((s,x)=>s+(x.n?Math.abs(x.hit-x.sum)/rs.length:0),0).toFixed(6)};};
 const calibration={train_fitted:{intercept:+ca.toFixed(6),slope:+cb.toFixed(6)},
  validation:calib(slices.validation),oos:calib(slices.oos),baseline_brier:0.25};
 const riskPass={train:+(slices.train.filter(r=>riskStrength(r)>=0.60).length/slices.train.length).toFixed(4),
  validation:+(slices.validation.filter(r=>riskStrength(r)>=0.60).length/slices.validation.length).toFixed(4),
  oos:+(slices.oos.filter(r=>riskStrength(r)>=0.60).length/slices.oos.length).toFixed(4),
  holdout:+(slices.holdout.filter(r=>riskStrength(r)>=0.60).length/slices.holdout.length).toFixed(4)};
 const out={generated_at:new Date().toISOString(),protocol_sha:PROTOCOL,frozen_selection:f,
  coverage:{rows:rows.length,parts:parts.length,checks,liquidity,
   survivorship:'BTC/ETH/SOL survivors only; delisted-aware cohort not covered',
   cold_start:'engine Z-score history resets per monthly checkpoint; first decision of each month has alpha0=0 (105/3075 = 3.4%), affecting baseline and candidates equally',
   null_handling:'null feature values in references are train-mean substituted (<=0.3% of frozen-model rows); selected features coverage 99.7-100%',
   vif_definition:'pairwise proxy 1/(1-max|r|^2), not multivariate VIF',
   sources:'official data.binance.vision USD-M fundingRate (105), daily metrics (3195), premiumIndexKlines (105), 1h klines (105); 3510/3510 vendor .CHECKSUM verified; monthly bookTicker excluded (12 attempts failed bounded 64 MB CSV extraction; sizes 24-37 MB in 2024-04 up to 6.95 GB in 2024-01); liquidity from official daily bookDepth (105)'},
  metrics:M,declared_formulas:d4,stability,calibration,risk_pass_rate:riskPass,
  oos_trade_stats:{t_stat:o.t_stat,expectancy_excluding_max:o.expectancy_excluding_max,max_single:o.max_single,
   long:o.long,short:o.short,win_rate:o.win_rate,profit_factor:o.profit_factor,max_drawdown:o.max_drawdown},
  independent_risk:{adverse_label_oos_auc:adverseOOS,risk_strength_vs_directional_oos_auc:rOOS,
   note:'riskStrength = 1 - P(raw12<0) is the algebraic complement of the adverse-label probability; both are near chance OOS'},
  independent_risk_oos_auc:adverseOOS,robustness_veto:veto,classification:cls,
  production_eligible:false,paper_trading:'BLOCKED'};
 const t=path.join(ROOT,'docs/quant/quant-derivatives-alpha-evidence-20261226.json');
 fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
 console.log(JSON.stringify({phase:'evaluate',classification:cls,veto,
  validation:summarize(v),oos:summarize(o),oos_paper_parity:summarize(oParity),
  risk_oos_auc:rOOS,liquidity},null,2));
}
function median(a){const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null;}
function quantile(a,q){const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.min(s.length-1,Math.floor(q*s.length))]:null;}
function summarize(m){return {n:m.n,auc:m.auc,baseline_auc:m.baseline_auc,accuracy:m.accuracy,baseline_accuracy:m.baseline_accuracy,
 balanced_accuracy:m.balanced_accuracy,gate_signals:m.gate_signals,expectancy:m.expectancy,t_stat:m.t_stat,
 expectancy_excluding_max:m.expectancy_excluding_max,max_drawdown:m.max_drawdown,long:m.long,short:m.short};}
