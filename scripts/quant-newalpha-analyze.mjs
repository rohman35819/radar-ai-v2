#!/usr/bin/env node
/** Two-phase pre-registered analysis: freeze on train+validation, then single final OOS evaluation. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.NEWALPHA_OUT_DIR;
const PHASE=process.argv[2];
if(!OUT||!['freeze','evaluate'].includes(PHASE))throw new Error('NEWALPHA_OUT_DIR and phase freeze|evaluate required');
const PROTOCOL='9b3098c10774ad50d943bb68afe8aa9c2d0cd6e6';
const parts=fs.readdirSync(path.join(OUT,'parts')).filter(f=>f.endsWith('.json'))
 .map(f=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',f),'utf8')));
const errors=parts.filter(p=>p.error).map(p=>({sym:p.sym,month:p.month,error:p.error}));
if(errors.length)throw new Error('PART_ERRORS:'+JSON.stringify(errors));
const checks=parts.reduce((a,p)=>({alignment_ok:a.alignment_ok+(p.checks?.alignment_ok||0),
 alignment_fail:a.alignment_fail+(p.checks?.alignment_fail||0),
 no_leak_ok:a.no_leak_ok+(p.checks?.no_leak_ok||0),no_leak_fail:a.no_leak_fail+(p.checks?.no_leak_fail||0)}),
 {alignment_ok:0,alignment_fail:0,no_leak_ok:0,no_leak_fail:0});
if(checks.alignment_fail||checks.no_leak_fail)throw new Error('LABEL_OR_LEAK_VIOLATION');
const rows=parts.flatMap(p=>p.decisions);
const day=r=>r.as_of.slice(0,10);
const SPLIT_MAIN=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
const SPLIT_AGG=d=>d<'2025-07-01'?'train':d<'2026-01-01'?'validation':d<'2026-07-01'?'oos':'holdout';
for(const r of rows){r.split_main=SPLIT_MAIN(day(r));r.split_agg=SPLIT_AGG(day(r));}
const GROUPS={
 S1:['s1_basis_z','s1_basis_chg','s1_spot_lead_z','s1_vol_share_z'],
 S2_base:['s2_taker_z','s2_taker6_z','s2_trade_cnt_z'],
 S2_agg:['s2_aggr_imb','s2_aggr_large','s2_aggr_cnt','s2_aggr_vpin'],
 S3:['s3_book_imb','s3_book_near','s3_book_slope'],
};
const RISK_FULL=['r_vol','r_dd','r_volshock'];
const RISK_BOOK=['r_book_imb_abs','r_book_notional'];
const ALL=[...GROUPS.S1,...GROUPS.S2_base,...GROUPS.S2_agg,...GROUPS.S3,...RISK_FULL,...RISK_BOOK,'alpha0'];
const get=(r,k)=>{if(k in r)return r[k];
 const idx=k.indexOf('_'),g=k.slice(0,idx),rest=k.slice(idx+1);
 if(r[g]&&rest in r[g])return r[g][rest];
 for(const o of [r.s1,r.s2,r.s3,r.risk])if(o&&k in o)return o[k];
 return null;};
const sig=x=>1/(1+Math.exp(-Math.max(-30,Math.min(30,x))));
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const sd=a=>{if(a.length<2)return 1;const m=mean(a);return Math.sqrt(a.reduce((x,y)=>x+(y-m)**2,0)/a.length);};
const auc=(ys,ss)=>{const pairs=ys.map((y,i)=>({y,s:Number.isFinite(ss[i])?ss[i]:0})).sort((a,b)=>a.s-b.s);
 const pos=pairs.filter(p=>p.y===1).length,neg=pairs.length-pos;if(!pos||!neg)return null;
 let rp=0,i=0;while(i<pairs.length){let j=i;while(j<pairs.length&&pairs[j].s===pairs[i].s)j++;
  const avg=(i+1+j)/2;for(let k=i;k<j;k++)if(pairs[k].y===1)rp+=avg;i=j;}
 return +((rp-pos*(pos+1)/2)/(pos*neg)).toFixed(6);};
const pearson=(a,b)=>{const n=Math.min(a.length,b.length);if(n<10)return null;
 const x=a.slice(0,n),y=b.slice(0,n),mx=mean(x),my=mean(y);
 const num=x.reduce((s,v,i)=>s+(v-mx)*(y[i]-my),0),dx=Math.sqrt(x.reduce((s,v)=>s+(v-mx)**2,0)),dy=Math.sqrt(y.reduce((s,v)=>s+(v-my)**2,0));
 return dx>1e-12&&dy>1e-12?+(num/(dx*dy)).toFixed(4):null;};
const fitLogistic=(X,Y,epochs=400,lr=0.05)=>{const k=X[0].length;let w=new Array(k).fill(0),b=0;
 for(let e=0;e<epochs;e++){const g=new Array(k).fill(0);let gb=0;
  for(let i=0;i<X.length;i++){const err=Y[i]-sig(b+w.reduce((s,v,j)=>s+v*X[i][j],0));gb+=err;
   for(let j=0;j<k;j++)g[j]+=err*X[i][j];}
  b+=lr*gb/X.length;for(let j=0;j<k;j++)w[j]+=lr*g[j]/X.length;}
 return {w,b};};
const normalize=(rs,keys,stats)=>{const st=stats||Object.fromEntries(keys.map(k=>{
  const v=rs.map(r=>get(r,k)).filter(x=>x!==null&&Number.isFinite(x));
  return [k,{mu:mean(v),sd:Math.max(sd(v),1e-9),n:v.length}];}));
 const X=rs.map(r=>keys.map(k=>{const v=get(r,k);return v===null||!Number.isFinite(v)?0:(v-st[k].mu)/st[k].sd;}));
 return {X,st};};
const makeScore=(model,keys,st)=>r=>model.b+keys.reduce((s,k,j)=>{const v=get(r,k);
 return s+(v===null||!Number.isFinite(v)?0:(v-st[k].mu)/st[k].sd)*model.w[j];},0);
const metricSet=(rs,scoreOf,riskOf,label)=>{
 const ys=rs.map(r=>r.target_up?1:0),sc=rs.map(scoreOf);
 const dir=sc.map(s=>s>0?1:s<0?-1:0);
 const hit=rs.map((r,i)=>dir[i]!==0&&((dir[i]>0&&r.target_up)||(dir[i]<0&&!r.target_up)));
 const up=ys.map((y,i)=>({y,hit:hit[i]})).filter(x=>x.y===1),dn=ys.map((y,i)=>({y,hit:hit[i]})).filter(x=>x.y===0);
 const a=rs.map((r,i)=>dir[i]*r.raw-0.0006-0.0001/3*12);
 const pn=[];let passes=0,cRej=0,rRej=0,bRej=0;
 const bySym={},byReg={};
 for(let i=0;i<rs.length;i++){const r=rs[i];
  bySym[r.symbol]=bySym[r.symbol]||{n:0,hit:0};byReg[r.regime]=byReg[r.regime]||{n:0,hit:0};
  bySym[r.symbol].n++;byReg[r.regime].n++;if(hit[i]){bySym[r.symbol].hit++;byReg[r.regime].hit++;}
  const cp=Math.abs(sc[i])>=0.65,rp=riskOf(r)>=0.60;
  if(dir[i]===0)continue;
  if(cp&&rp){passes++;pn.push(a[i]);}else if(!cp&&rp)cRej++;else if(cp&&!rp)rRej++;else bRej++;}
 const wins=pn.filter(x=>x>0),eq=pn.reduce((s,x)=>s+x,0);
 let run=0,peak=0,dd=0;for(const x of pn){run+=x;peak=Math.max(peak,run);dd=Math.max(dd,peak-run);}
 for(const k of Object.keys(bySym))bySym[k].accuracy=+(bySym[k].hit/bySym[k].n).toFixed(4);
 for(const k of Object.keys(byReg))byReg[k].accuracy=+(byReg[k].hit/byReg[k].n).toFixed(4);
 return {split:label,n:rs.length,auc:auc(ys,sc),baseline_auc:auc(ys,rs.map(r=>r.alpha0)),
  accuracy:+(hit.filter(Boolean).length/rs.length).toFixed(4),
  baseline_accuracy:+(rs.filter(r=>r.hit0).length/rs.length).toFixed(4),
  balanced_accuracy:+(((up.length?up.filter(x=>x.hit).length/up.length:0.5)+(dn.length?dn.filter(x=>x.hit).length/dn.length:0.5))/2).toFixed(4),
  gate_signals:passes,trades:pn.length,win_rate:pn.length?+(wins.length/pn.length).toFixed(4):null,
  net_pnl:+eq.toFixed(8),expectancy:pn.length?+(eq/pn.length).toFixed(8):null,max_drawdown:+dd.toFixed(8),
  by_symbol:bySym,by_regime:byReg,reject:{confidence:cRej,risk:rRej,both:bRej}};
};
const buildCandidate=(train,val,keys)=>{
 const {X,st}=normalize(train,keys),m=fitLogistic(X,train.map(r=>r.target_up?1:0));
 return {keys,weights:m.w.map(x=>+x.toFixed(6)),intercept:+m.b.toFixed(6),stats:st,scoreOf:makeScore(m,keys,st)};
};
if(PHASE==='freeze'){
 const tr=rows.filter(r=>r.split_main==='train'),va=rows.filter(r=>r.split_main==='validation');
 const trA=rows.filter(r=>r.split_agg==='train'),vaA=rows.filter(r=>r.split_agg==='validation');
 const dev=rows.filter(r=>r.split_main==='train'||r.split_main==='validation');
 const corr={},vif={};
 for(const a of ALL){corr[a]={};for(const b of ALL)
  corr[a][b]=pearson(dev.map(r=>get(r,a)||0),dev.map(r=>get(r,b)||0));}
 for(const k of ALL){const others=ALL.filter(x=>x!==k&&corr[k][x]!==null);
  vif[k]=+(1/Math.max(1-Math.max(...others.map(x=>Math.abs(corr[k][x])))**2,1e-6)).toFixed(3);}
 const featureRank={};
 for(const [g,keys] of Object.entries(GROUPS)){
  const useAgg=g==='S2_agg',t=useAgg?trA:tr,v=useAgg?vaA:va;
  featureRank[g]=keys.map(k=>{const tv=t.map(r=>get(r,k)).filter(x=>x!==null&&Number.isFinite(x));
   if(tv.length<50)return {feature:k,train_sign:null,validation_auc:null,train_coverage:t.length?+(tv.length/t.length).toFixed(4):0,corr_with_alpha0:corr[k].alpha0??null,vif:vif[k]};
   const sign=pearson(tv,t.filter(r=>get(r,k)!==null&&Number.isFinite(get(r,k))).map(r=>r.target_up?1:0))>=0?1:-1;
   return {feature:k,train_sign:sign,validation_auc:auc(v.map(r=>r.target_up?1:0),v.map(r=>sign*(get(r,k)||0))),
    train_coverage:t.length?+(tv.length/t.length).toFixed(4):0,corr_with_alpha0:corr[k].alpha0??null,vif:vif[k]};})
   .sort((a,b)=>(b.validation_auc??-1)-(a.validation_auc??-1));
 }
 const {X:Xr,st:str}=normalize(tr,RISK_FULL);
 const rm=fitLogistic(Xr,tr.map(r=>r.target_up?1:0));
 const risk={keys:RISK_FULL,weights:rm.w.map(x=>+x.toFixed(6)),intercept:+rm.b.toFixed(6),stats:str};
 const riskOf=makeScore(rm,RISK_FULL,str);
 const select=(groups,exclude)=>{const chosen={},used=new Set(['alpha0',...exclude]);
  for(const g of groups){chosen[g]=[];
   for(const c of featureRank[g]){
    if(chosen[g].length>=3)break;
    if(c.validation_auc===null||Math.abs(c.corr_with_alpha0||0)>0.90||used.has(c.feature))continue;
    used.add(c.feature);chosen[g].push(c.feature);}}
  return chosen;};
 const selFull=select(['S1','S2_base'],[]);
 const keysFull=['alpha0',...selFull.S1,...selFull.S2_base];
 const cFull=buildCandidate(tr,va,keysFull);
 const scFull=r=>Math.tanh(cFull.scoreOf(r)); // production confidence scale [-1,1]
 const selAgg=select(['S1','S2_base','S2_agg'],[]);
 const keysAgg=['alpha0',...selAgg.S1,...selAgg.S2_base,...selAgg.S2_agg];
 const cAgg=buildCandidate(trA,vaA,keysAgg);
 const scAgg=r=>Math.tanh(cAgg.scoreOf(r));
 const ablation={};
 for(const k of keysFull.slice(1)){
  const keys=keysFull.filter(x=>x!==k),c=buildCandidate(tr,va,keys);
  ablation[k]=+(auc(va.map(r=>r.target_up?1:0),va.map(r=>Math.tanh(c.scoreOf(r))))-auc(va.map(r=>r.target_up?1:0),va.map(scFull))).toFixed(6);
 }
 const ablationAgg={};
 for(const k of keysAgg.slice(1)){
  const keys=keysAgg.filter(x=>x!==k),c=buildCandidate(trA,vaA,keys);
  ablationAgg[k]=+(auc(vaA.map(r=>r.target_up?1:0),vaA.map(r=>Math.tanh(c.scoreOf(r))))-auc(vaA.map(r=>r.target_up?1:0),vaA.map(scAgg))).toFixed(6);
 }
 const strip=c=>({keys:c.keys,weights:c.weights,intercept:c.intercept,stats:c.stats});
 // Per-source reference candidates (train-fitted, frozen before OOS) for incremental value measurement.
 const refSpecs={alpha0_only:['alpha0'],B0_plus_S1:['alpha0',...selFull.S1],B0_plus_S2_base:['alpha0',...selFull.S2_base]};
 const refs={};
 for(const [name,keys] of Object.entries(refSpecs)){
  const c=buildCandidate(tr,va,keys);
  refs[name]={keys:c.keys,weights:c.weights,intercept:c.intercept,stats:c.stats,scoreOf:r=>Math.tanh(c.scoreOf(r))};
 }
 const frozen={protocol_sha:PROTOCOL,frozen_at:new Date().toISOString(),parts:parts.length,checks,rows:rows.length,
  baseline:{validation_auc:auc(va.map(r=>r.target_up?1:0),va.map(r=>r.alpha0)),
   validation_balanced:metricSet(va,r=>r.alpha0,riskOf,'validation').balanced_accuracy,
   agg_validation_auc:auc(vaA.map(r=>r.target_up?1:0),vaA.map(r=>r.alpha0))},
  corr_with_alpha0:Object.fromEntries(ALL.map(k=>[k,corr[k].alpha0??null])),
  max_pairwise_corr:Object.fromEntries(ALL.map(k=>[k,Math.max(...ALL.filter(x=>x!==k&&corr[k][x]!==null).map(x=>Math.abs(corr[k][x])))] )),
  vif,feature_rank:featureRank,risk,selected:{full:selFull,agg:selAgg},
  candidates:{full:strip(cFull),agg:strip(cAgg)},references:refs,
  ablation_validation_delta_auc:{full:ablation,agg:ablationAgg},
  validation_metric:{full:metricSet(va,scFull,riskOf,'validation'),agg:metricSet(vaA,scAgg,riskOf,'agg-validation')}};
 const t=path.join(ROOT,'docs/quant/quant-newalpha-frozen-selection-20261225.json');
 fs.writeFileSync(t+'.tmp',JSON.stringify(frozen,null,2)+'\n');fs.renameSync(t+'.tmp',t);
 console.log(JSON.stringify({phase:'freeze',baseline:frozen.baseline,selected:frozen.selected,
  keysFull,keysAgg,validation:summarize(frozen.validation_metric.full),validation_agg:summarize(frozen.validation_metric.agg)},null,2));
}else{
 const f=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-newalpha-frozen-selection-20261225.json'),'utf8'));
 if(f.protocol_sha!==PROTOCOL)throw new Error('PROTOCOL_MISMATCH');
 const riskOf=makeScore({b:f.risk.intercept,w:f.risk.weights},f.risk.keys,f.risk.stats);
 const sFull=r=>Math.tanh(makeScore({b:f.candidates.full.intercept,w:f.candidates.full.weights},f.candidates.full.keys,f.candidates.full.stats)(r));
 const sAgg=r=>Math.tanh(makeScore({b:f.candidates.agg.intercept,w:f.candidates.agg.weights},f.candidates.agg.keys,f.candidates.agg.stats)(r));
 const slices={
  main:{train:rows.filter(r=>r.split_main==='train'),validation:rows.filter(r=>r.split_main==='validation'),
   oos:rows.filter(r=>r.split_main==='oos'),holdout:rows.filter(r=>r.split_main==='holdout')},
  agg:{train:rows.filter(r=>r.split_agg==='train'),validation:rows.filter(r=>r.split_agg==='validation'),
   oos:rows.filter(r=>r.split_agg==='oos'),holdout:rows.filter(r=>r.split_agg==='holdout')},
  book:rows.filter(r=>r.s3&&r.s3.book_imb!==null&&r.s3.book_imb!==undefined),
 };
 const metrics={full:{},agg:{},baseline_main:{},baseline_agg:{},book:{},references:{},risk_filter:{}};
 for(const s of ['train','validation','oos','holdout']){
  metrics.full[s]=metricSet(slices.main[s],sFull,riskOf,s);
  metrics.baseline_main[s]=metricSet(slices.main[s],r=>r.alpha0,riskOf,s);
  metrics.agg[s]=metricSet(slices.agg[s],sAgg,riskOf,s);
  metrics.baseline_agg[s]=metricSet(slices.agg[s],r=>r.alpha0,riskOf,s);
  metrics.risk_filter[s]={auc:auc(slices.main[s].map(r=>r.target_up?1:0),slices.main[s].map(riskOf)),
   pass_rate:+(slices.main[s].filter(r=>riskOf(r)>=0.60).length/slices.main[s].length).toFixed(4)};
  metrics.references[s]={};
  for(const [name,ref] of Object.entries(f.references)){
   const sc=r=>Math.tanh(makeScore({b:ref.intercept,w:ref.weights},ref.keys,ref.stats)(r));
   metrics.references[s][name]=metricSet(slices.main[s],sc,riskOf,s);
  }
 }
 const oosTradeDetail=slices.main.oos.filter(r=>Math.abs(sFull(r))>=0.65&&riskOf(r)>=0.60&&sFull(r)!==0)
  .map(r=>({as_of:r.as_of,symbol:r.symbol,confidence:+sFull(r).toFixed(6),risk:+riskOf(r).toFixed(6),
   direction:sFull(r)>0?'LONG':'SHORT',raw:r.raw,net:+(Math.sign(sFull(r))*r.raw-0.0006-0.0001/3*12).toFixed(8),regime:r.regime}));
 // Bounded S3 real-book descriptive check (105 matched days, book features vs target) and real-book risk filter
 const bookTimeViolations=slices.book.filter(r=>r.book_meta&&r.book_meta.time>Date.parse(r.as_of)).length;
 const bookAuc=auc(slices.book.map(r=>r.target_up?1:0),slices.book.map(r=>r.s3.book_imb));
 const bookRiskAuc=auc(slices.book.map(r=>r.target_up?1:0),slices.book.map(r=>r.risk.r_book_imb_abs));
 metrics.book={n:slices.book.length,book_imbalance_auc:bookAuc,book_risk_abs_imbalance_auc:bookRiskAuc,
  book_time_guard_violations:bookTimeViolations,
  combined_gate:metricSet(slices.book,sFull,riskOf,'book_105_days')};
 const stability={};
 for(const k of [...f.candidates.full.keys.slice(1),...f.candidates.agg.keys.slice(1)]){
  if(stability[k])continue;
  stability[k]={};
  for(const s of ['train','validation','oos','holdout']){
   const rs=slices.main[s],ys=rs.map(r=>r.target_up?1:0),vs=rs.map(r=>get(r,k)||0);
   stability[k][s]={auc:auc(ys,vs),corr:pearson(vs,ys)};}
  stability[k].by_symbol=Object.fromEntries(['BTCUSDT','ETHUSDT','SOLUSDT'].map(sym=>{
   const rs=rows.filter(r=>r.symbol===sym);return [sym,auc(rs.map(r=>r.target_up?1:0),rs.map(r=>get(r,k)||0))];}));
  stability[k].by_regime=Object.fromEntries(['low_vol','mid_vol','high_vol'].map(rg=>{
   const rs=rows.filter(r=>r.regime===rg);return [rg,auc(rs.map(r=>r.target_up?1:0),rs.map(r=>get(r,k)||0))];}));
 }
 const pn=oosTradeDetail.map(t=>t.net),n=pn.length,mu=mean(pn);
 const s=sd(pn),tstat=n>1&&s>0?mu/(s/Math.sqrt(n)):null;
 const mx=Math.max(...pn),exOut=pn.filter(x=>x!==mx);
 const dayCount={};for(const t of oosTradeDetail)dayCount[t.as_of.slice(0,10)]=(dayCount[t.as_of.slice(0,10)]||0)+1;
 const oosTradeStats={n,wins:pn.filter(x=>x>0).length,mean:+mu.toFixed(8),std:+(s||0).toFixed(8),
  t_stat:tstat===null?null:+tstat.toFixed(4),max_single:+mx.toFixed(8),
  mean_excluding_max_single:+mean(exOut).toFixed(8),
  long:oosTradeDetail.filter(t=>t.direction==='LONG').length,short:oosTradeDetail.filter(t=>t.direction==='SHORT').length,
  high_vol:oosTradeDetail.filter(t=>t.regime==='high_vol').length,
  max_trades_same_day:Math.max(0,...Object.values(dayCount))};
 // Train-fitted reliability calibration of |frozen combined confidence| (no OOS fitting).
 let ca=0,cb=0;for(let e=0;e<400;e++){let ga=0,gb=0;
  for(const r of slices.main.train){const p=sig(ca+cb*Math.abs(sFull(r))),y=r.target_up?1:0,err=y-p;ga+=err;gb+=err*Math.abs(sFull(r));}
  ca+=0.01*ga/slices.main.train.length;cb+=0.01*gb/slices.main.train.length;}
 const calib=(rs)=>{let brier=0;const b=Array.from({length:10},()=>({n:0,sum:0,hit:0}));
  for(const r of rs){const p=sig(ca+cb*Math.abs(sFull(r))),y=r.target_up?1:0;brier+=(y-p)**2;
   const k=Math.min(9,Math.floor(p*10));b[k].n++;b[k].sum+=p;b[k].hit+=y;}
  const ece=b.reduce((s,x)=>s+(x.n?Math.abs(x.hit-x.sum)/rs.length:0),0);
  return {brier:+(brier/rs.length).toFixed(6),ece:+ece.toFixed(6)};};
 const calibration={train_fitted:{intercept:+ca.toFixed(6),slope:+cb.toFixed(6)},
  validation:calib(slices.main.validation),oos:calib(slices.main.oos),baseline_brier:0.25};
 const mechanical=decide(metrics,f);
 const vetoReasons=[];
 if(oosTradeStats.t_stat<2)vetoReasons.push('oos_t_stat_below_2');
 if(oosTradeStats.mean_excluding_max_single<=0)vetoReasons.push('positive_mean_depends_on_single_outlier');
 if(metrics.risk_filter.oos.auc<0.55)vetoReasons.push('independent_risk_oos_auc_below_0.55');
 if(Object.values(f.ablation_validation_delta_auc.full).filter(x=>x>0).length>2)vetoReasons.push('majority_of_features_harm_validation_auc');
 if(f.references.alpha0_only&&metrics.full.validation.auc<metrics.references.validation.alpha0_only.auc)
  vetoReasons.push('combined_validation_auc_below_calibrated_alpha0_only_reference');
 const finalDecision=mechanical==='ADOPT'&&vetoReasons.length===0?'ADOPT_RESEARCH_CANDIDATE':'NO-GO';
 const out={generated_at:new Date().toISOString(),protocol_sha:PROTOCOL,frozen_selection:f,
  coverage:{rows:rows.length,parts:parts.length,checks,agg_rows:rows.filter(r=>r.agg_meta).length,
   book_rows:slices.book.length,agg_span_median_s:median(rows.filter(r=>r.agg_meta).map(r=>r.agg_meta.span_s)),
   survivorship:'BTC/ETH/SOL survivors only; delisted-aware cohort not covered',
   horizons:'H12 primary only; H6/H24/H48 sensitivity declared in pre-registration but not executed',
   cost_model:'fee+slippage 0.0006 round-trip + funding 0.0001/3*12 (production paper default implies 0.0010 round-trip)'},
  metrics,stability,calibration,oos_trade_detail:oosTradeDetail,oos_trade_stats:oosTradeStats,
  verdict:mechanical,final_decision:finalDecision,robustness_veto:vetoReasons,
  production_promotion:false,paper_trading:'BLOCKED'};
 const t=path.join(ROOT,'docs/quant/quant-newalpha-evidence-20261225.json');
 fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
 console.log(JSON.stringify({phase:'evaluate',coverage:out.coverage,
  validation_full:summarize(metrics.full.validation),oos_full:summarize(metrics.full.oos),
  validation_agg:summarize(metrics.agg.validation),oos_agg:summarize(metrics.agg.oos),
  baseline_oos:summarize(metrics.baseline_main.oos),verdict:out.verdict},null,2));
}
function median(a){const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null;}
function summarize(m){return {n:m.n,auc:m.auc,baseline_auc:m.baseline_auc,accuracy:m.accuracy,baseline_accuracy:m.baseline_accuracy,
 balanced_accuracy:m.balanced_accuracy,gate_signals:m.gate_signals,expectancy:m.expectancy,max_drawdown:m.max_drawdown};}
function decide(metrics,f){
 const v=metrics.full.validation,o=metrics.full.oos,oa=metrics.agg.oos;
 const valImpFull=v.auc>v.baseline_auc&&v.balanced_accuracy>v.baseline_accuracy;
 const valImpAgg=metrics.agg.validation.auc>metrics.agg.validation.baseline_auc;
 const oosOk=(o.gate_signals>0&&o.expectancy>0&&o.auc>0.5)||(oa.gate_signals>0&&oa.expectancy>0&&oa.auc>0.5);
 return valImpFull&&oosOk?'ADOPT':(valImpAgg&&oosOk?'ADOPT_AGG_ONLY':'NO-GO');
}
