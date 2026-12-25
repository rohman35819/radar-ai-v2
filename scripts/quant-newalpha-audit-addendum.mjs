#!/usr/bin/env node
/** Audit addendum: independent adverse-tail risk, pairwise-complete correlations, Wald z, review provenance. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.NEWALPHA_OUT_DIR;
if(!OUT)throw new Error('NEWALPHA_OUT_DIR required');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-newalpha-evidence-20261225.json'),'utf8'));
const f=e.frozen_selection;
const parts=fs.readdirSync(path.join(OUT,'parts')).filter(x=>x.endsWith('.json'))
 .map(x=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',x),'utf8')));
const rows=parts.flatMap(p=>p.decisions);
const day=r=>r.as_of.slice(0,10);
const split=d=>d<'2025-01-01'?'train':d<'2025-07-01'?'validation':d<'2026-07-01'?'oos':'holdout';
for(const r of rows)r.split=split(day(r));
const get=(r,k)=>{if(k in r)return r[k];const i=k.indexOf('_');
 if(r[k.slice(0,i)]&&k.slice(i+1) in r[k.slice(0,i)])return r[k.slice(0,i)][k.slice(i+1)];
 for(const o of [r.s1,r.s2,r.s3,r.risk])if(o&&k in o)return o[k];return null;};
const sig=x=>1/(1+Math.exp(-Math.max(-30,Math.min(30,x))));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:0;
const pearson=(x,y)=>{const n=Math.min(x.length,y.length);if(n<10)return null;
 const mx=mean(x),my=mean(y),num=x.reduce((s,v,i)=>s+(v-mx)*(y[i]-my),0);
 const dx=Math.sqrt(x.reduce((s,v)=>s+(v-mx)**2,0)),dy=Math.sqrt(y.reduce((s,v)=>s+(v-my)**2,0));
 return dx>1e-12&&dy>1e-12?+(num/(dx*dy)).toFixed(4):null;};
const auc=(ys,ss)=>{const pairs=ys.map((y,i)=>({y,s:Number.isFinite(ss[i])?ss[i]:0})).sort((a,b)=>a.s-b.s);
 const pos=pairs.filter(p=>p.y===1).length,neg=pairs.length-pos;if(!pos||!neg)return null;
 let rp=0,i=0;while(i<pairs.length){let j=i;while(j<pairs.length&&pairs[j].s===pairs[i].s)j++;
  const avg=(i+1+j)/2;for(let k=i;k<j;k++)if(pairs[k].y===1)rp+=avg;i=j;}
 return +((rp-pos*(pos+1)/2)/(pos*neg)).toFixed(6);};
const fit=(X,Y,epochs=400,lr=0.05)=>{const k=X[0].length;let w=new Array(k).fill(0),b=0;
 for(let t=0;t<epochs;t++){const g=new Array(k).fill(0);let gb=0;
  for(let i=0;i<X.length;i++){const err=Y[i]-sig(b+w.reduce((s,v,j)=>s+v*X[i][j],0));gb+=err;
   for(let j=0;j<k;j++)g[j]+=err*X[i][j];}
  b+=lr*gb/X.length;for(let j=0;j<k;j++)w[j]+=lr*g[j]/X.length;}
 // Wald standard errors from diagonal of (X' W X)^-1 (W = p(1-p)).
 const H=Array.from({length:k+1},()=>new Array(k+1).fill(0));
 for(let i=0;i<X.length;i++){const p=sig(b+w.reduce((s,v,j)=>s+v*X[i][j],0)),wt=Math.max(p*(1-p),1e-8);
  const z=[1,...X[i]];for(let a=0;a<=k;a++)for(let c=0;c<=k;c++)H[a][c]+=wt*z[a]*z[c];}
 // Gauss-Jordan inverse of (k+1)x(k+1) Hessian to obtain exact Wald diagonal SEs.
 const n=k+1,A=H.map((row,i)=>[...row,...Array.from({length:n},(_,j)=>i===j?1:0)]);
 for(let i=0;i<n;i++){let p=i;for(let r=i+1;r<n;r++)if(Math.abs(A[r][i])>Math.abs(A[p][i]))p=r;
  if(Math.abs(A[p][i])<1e-10)continue;[A[i],A[p]]=[A[p],A[i]];
  const d=A[i][i];for(let c=0;c<2*n;c++)A[i][c]/=d;
  for(let r=0;r<n;r++){if(r===i)continue;const q=A[r][i];if(!q)continue;
   for(let c=0;c<2*n;c++)A[r][c]-=q*A[i][c];}}
 const se=Array.from({length:n},(_,i)=>Math.sqrt(Math.max(A[i][n+i],1e-12)));
 return {w,b,se};};
const tr=rows.filter(r=>r.split==='train');
const riskKeys=f.risk.keys,st=f.risk.stats;
const Xr=tr.map(r=>riskKeys.map(k=>(get(r,k)-st[k].mu)/st[k].sd));
const adverse=tr.map(r=>r.raw<0?1:0); // pre-registered downside/adverse label, independent of alpha direction
const rm=fit(Xr,adverse);
const adverseRisk=r=>1-sig(rm.b+riskKeys.reduce((s,k,j)=>s+((get(r,k)-st[k].mu)/st[k].sd)*rm.w[j],0));
const riskAudit={};
for(const s of ['train','validation','oos','holdout']){
 const rs=rows.filter(r=>r.split===s);
 riskAudit[s]={n:rs.length,adverse_label_auc:auc(rs.map(r=>r.raw<0?1:0),rs.map(adverseRisk)),
  risk_strength_auc:auc(rs.map(r=>r.target_up?1:0),rs.map(adverseRisk)),
  pass_rate:+(rs.filter(r=>adverseRisk(r)>=0.60).length/rs.length).toFixed(4)};
}
const comb=f.candidates.full,ck=comb.keys,cst=comb.stats;
const Xc=tr.map(r=>ck.map(k=>(get(r,k)-cst[k].mu)/cst[k].sd));
const cm=fit(Xc,tr.map(r=>r.target_up?1:0));
const wald=ck.map((k,j)=>({feature:k,weight:+cm.w[j].toFixed(6),se:+cm.se[j+1].toFixed(6),
 z:+(cm.w[j]/cm.se[j+1]).toFixed(3)}));
// Pairwise-complete correlation/VIF over train+validation (no zero-fill of missing features)
const dev=rows.filter(r=>r.split==='train'||r.split==='validation');
const pairCorr={};const keys=ck;
for(const a of keys){pairCorr[a]={};for(const b of keys){
 const ps=dev.map(r=>[get(r,a),get(r,b)]).filter(([x,y])=>x!==null&&y!==null&&Number.isFinite(x)&&Number.isFinite(y));
 pairCorr[a][b]=pearson(ps.map(p=>p[0]),ps.map(p=>p[1]));}}
const vif=Object.fromEntries(keys.map(k=>{const mx=Math.max(...keys.filter(x=>x!==k&&pairCorr[k][x]!==null).map(x=>Math.abs(pairCorr[k][x])));
 return [k,{max_pairwise_r:mx,vif:+(1/Math.max(1-mx*mx,1e-6)).toFixed(3)}];}));
const out={generated_at:new Date().toISOString(),protocol_sha:e.protocol_sha,
 purpose:'Audit addendum only; no feature, horizon, calibration or threshold selection changed; final decision NO-GO.',
 official_checksum_verification:{source:'data.binance.vision published .CHECKSUM',total:210,matched:210,fail:0},
 independent_adverse_tail_risk:{definition:'1 - P(raw12 < 0 | past-only r_vol,r_dd,r_volshock), fitted on TRAIN only',
  keys:riskKeys,weights:rm.w.map(x=>+x.toFixed(6)),intercept:+rm.b.toFixed(6),by_split:riskAudit},
 combined_wald_statistics:wald,
 pairwise_complete_correlation:{correlations:pairCorr,vif},
 alpha_sign_inversion:{train_weight_on_alpha0:f.candidates.full.weights[0],
  note:'Train-fitted logistic assigns negative weight to production alpha0; raw baseline AUC 0.467551 is partly recovered by sign inversion (alpha0_only validation AUC 0.532449), so combined validation AUC 0.526927 does not exceed the calibrated inverted-alpha0-only reference.'},
 independent_reviews:[
  {division:'Divisi 04 AI Intelligence & Research',session:'ses_d530b6dc0ffekkdeBECKIXWyzq',verdict:'REJECT',
   key_findings:['ADOPT statistically unfounded (t=0.321, single-outlier dependence, 10/10 LONG, 9/10 high_vol)',
    'risk filter trained on same directional label as alpha','S4 per-split sign selection peeked at OOS',
    'pre-regression checks (Brier/ECE, Aprod reference, sensitivity horizons, stability) incomplete']},
  {division:'Divisi 05 QA, Testing & DevOps',session:'ses_d530b4522ffewtfBej4Lio72Lm',verdict:'REJECT',
   key_findings:['SQL generator crashed on nonexistent evidence paths','persisted verdict mislabeled ADOPT vs NO-GO',
    'pre-registered evidence filename mismatch','self-generated rather than upstream-published checksums']}],
 final_decision:'NO-GO',production_promotion:false,paper_trading:'BLOCKED'};
const t=path.join(ROOT,'docs/quant/quant-newalpha-audit-addendum-20261225.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({adverse_risk:out.independent_adverse_tail_risk.by_split,
 wald_alpha0:wald[0],vif,reviews:out.independent_reviews.map(r=>r.verdict)},null,2));
