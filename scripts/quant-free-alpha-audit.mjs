#!/usr/bin/env node
/** Read-only finalization audit of the 9 free-public-data alpha tracks + production readiness snapshot. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const PROD_JSON=process.env.PROD_AUDIT_JSON;
const TRACKS=[
 {id:1,name:'Calibration v2 symbol-disjoint',pr:'8022ea8adef867588a9a5dfdc2c694c26cb6a35f',prFile:'docs/quant/preregistration-calibration-v2-20261222.md',
  prFile:'docs/quant/preregistration-symbol-disjoint-calibration-20261222.md',
  report:'docs/quant/quant-calibration-v2-decision-20261222.md',evidence:'docs/quant/quant-calibration-v2-evidence-20261222.json',
  prNumber:483,merge:'6153093729937f1bd3b2309598dd4cc200d343eb',provenance:'quant-calib',rows:20,
  verdict:'NO-GO',summary:'3936 samples; 0 OOS signals; Brier 0.230327, ECE 0.0138, slope -0.073212'},
 {id:2,name:'Forward gate RCA (10 symbols x M30/H1/H4)',pr:null,prFile:null,
  report:'docs/quant/quant-forward-gate-rca-report-20261223.md',evidence:'docs/quant/quant-forward-gate-rca-20261223.json',
  prNumber:485,merge:'9bca474db6555e35a57cf874344bbd33e2604a9a',provenance:'quant-gate-rca',rows:1,
  verdict:'NO-GO',summary:'720/720 direction & risk reject; 720/720 formula sign conflict'},
 {id:3,name:'H1+H4 pre-registered factorial',pr:'be81ee6cf3743c114607d36b2eac9a1054704ade',prFile:'docs/quant/preregistration-h1h4-20261223.md',
  report:'docs/quant/quant-h1h4-report-20261223.md',evidence:'docs/quant/quant-h1h4-evidence-20261223.json',
  prNumber:487,merge:'63bee1045cb992a7dc6f910a389e948c5189742a',provenance:'quant-h1h4',rows:1,
  verdict:'NO-GO',summary:'3456 bars; 0 signals/0 ACCEPTED; H4 real liquidity pass 228/3031'},
 {id:4,name:'H1b rolling z-score + majority',pr:'7df47b7f079c1db9a93e36d6da360a719288c124',prFile:'docs/quant/preregistration-h1b-20261223.md',
  report:'docs/quant/quant-h1b-report-20261223.md',evidence:'docs/quant/quant-h1b-evidence-20261223.json',
  prNumber:489,merge:'132b44003682037d53c0a4a0d6a1ee44ddaae623',provenance:'quant-h1b',rows:1,
  verdict:'NO-GO',summary:'3600 samples; 1 losing train signal (-0.00227711); 0 validation/OOS'},
 {id:5,name:'H2+H3 multi-year (2024-2026)',pr:'b040239a8e8d1b49260002f69b837a9fff7a4ffd',prFile:'docs/quant/preregistration-h2h3-20261223.md',
  report:'docs/quant/quant-h2h3-report-20261223.md',evidence:'docs/quant/quant-h2h3-evidence-20261223.json',
  prNumber:492,merge:'c225d9acde9645ce12e527b49c6e5019b4deedb8',provenance:'quant-h2h3',rows:1,
  verdict:'NO-GO',summary:'3045 decisions; 0 signals in all 4 arms/splits/regimes/forward'},
 {id:6,name:'Structural alpha ablation (58 alpha-only)',pr:'e5f3c3e8b7fa51bb64351f2afdd18bf112cc126f',prFile:'docs/quant/preregistration-structural-alpha-20261224.md',
  report:'docs/quant/quant-structural-alpha-report-20261224.md',evidence:'docs/quant/quant-structural-alpha-evidence-20261224.json',
  prNumber:495,merge:'1030fbaf64d0b578db8dcc63abcfd5b8a9268517',provenance:'quant-struct',rows:1,
  verdict:'NO-GO',summary:'3075 decisions, 3 stages; 0 OOS/forward signals; intrinsic alpha weakness'},
 {id:7,name:'Directional horizon & label diagnosis',pr:'1cdd3bafcff8be81dd00605a99b2bf3b6b0dc21a',prFile:'docs/quant/preregistration-horizon-diagnosis-20261225.md',
  report:'docs/quant/quant-horizon-diagnosis-report-20261225.md',evidence:'docs/quant/quant-horizon-diagnosis-evidence-20261225.json',
  prNumber:497,merge:'f9eb1c381a4d835d0592e44b72431e2b1a260bc1',provenance:'quant-horizon',rows:1,
  verdict:'NO-GO',summary:'LABEL_INTACT; H3-H48 ~0.40-0.51 accuracy; 0 signals; no alpha predictive power'},
 {id:8,name:'New alpha sources (spot basis/taker/aggTrades/book)',pr:'9b3098c10774ad50d943bb68afe8aa9c2d0cd6e6',prFile:'docs/quant/preregistration-new-alpha-sources-20261225.md',
  report:'docs/quant/quant-new-alpha-report-20261225.md',evidence:'docs/quant/quant-newalpha-evidence-20261225.json',
  prNumber:500,merge:'f3fbe999d015196b53f3b908315e8e49e2058d59',provenance:'quant-newalpha',rows:1,
  verdict:'NO-GO',summary:'3075 decisions; OOS t=0.321, outlier-dependent, risk AUC 0.482; independent reviews REJECT'},
 {id:9,name:'DPFA-1 derivatives positioning & funding',pr:'aa5697ae96db7b9271b112d1ba12184856b36f55',prFile:'docs/quant/preregistration-derivatives-alpha-20261226.md',
  report:'docs/quant/quant-derivatives-alpha-report-20261226.md',evidence:'docs/quant/quant-derivatives-alpha-evidence-20261226.json',
  prNumber:502,merge:'a3fd06724ebfff94b5482df22d06feffce7f17ae',provenance:'quant-derivatives',rows:1,
  verdict:'NO-GO',summary:'3510 vendor checksums; 3075 decisions; val +0.0002 over alpha0_only, OOS AUC 0.4839/0 signals'},
];
const out={generated_at:new Date().toISOString(),decision:'NO-GO',scope:'free public data alpha search (9 tracks)',
 policy:'thresholds 0.65/0.60, strategy, risk, controls, RLS, permissions unchanged; Rp0; no fake signal',tracks:[],issues:[]};
for(const t of TRACKS){
 const rec={...t,report_exists:fs.existsSync(path.join(ROOT,t.report)),evidence_exists:fs.existsSync(path.join(ROOT,t.evidence)),
  prereg_exists:t.prFile?fs.existsSync(path.join(ROOT,t.prFile)):null};
 if(t.pr&&rec.prereg_exists){const txt=fs.readFileSync(path.join(ROOT,t.prFile),'utf8');rec.prereg_matches_sha=txt.includes(t.pr);}
 if(rec.evidence_exists){const j=JSON.parse(fs.readFileSync(path.join(ROOT,t.evidence),'utf8'));
  rec.evidence_protocol_sha=j.protocol_sha||null;rec.evidence_verdict=j.verdict||j.classification||j.final_decision||null;
  if(t.pr&&j.protocol_sha&&j.protocol_sha!==t.pr)out.issues.push('PROTOCOL_MISMATCH:'+t.name);}
 if(!rec.report_exists||!rec.evidence_exists||rec.prereg_exists===false)out.issues.push('MISSING_ARTIFACT:'+t.name);
 out.tracks.push(rec);
}
if(PROD_JSON&&fs.existsSync(PROD_JSON))out.production_readonly_audit=JSON.parse(fs.readFileSync(PROD_JSON,'utf8'));
const provGroups=out.production_readonly_audit?.research_groups||[];
const byGroup=Object.fromEntries(provGroups.map(g=>[g.group,g.rows]));
out.supabase_reconciliation={total:(out.production_readonly_audit||{}).research_evaluations_total,
 distinct_provenance:(out.production_readonly_audit||{}).research_distinct_provenance,
 nine_track_refs:Object.fromEntries(TRACKS.map(t=>[t.provenance,
  provGroups.filter(g=>g.group===t.provenance||g.group.startsWith(t.provenance+'-'))
   .reduce((s,g)=>s+g.rows,0)])),
 sum_tracks:TRACKS.reduce((s,t)=>s+provGroups.filter(g=>g.group===t.provenance||g.group.startsWith(t.provenance+'-'))
   .reduce((a,g)=>a+g.rows,0),0)};
if(out.supabase_reconciliation.distinct_provenance!==out.supabase_reconciliation.total)out.issues.push('DUPLICATE_PROVENANCE');
if(out.supabase_reconciliation.sum_tracks!==28)out.issues.push('NINE_TRACK_REF_MISSING');
const t=path.join(ROOT,'docs/quant/quant-free-alpha-closure-evidence-20261226.json');
fs.writeFileSync(t+'.tmp',JSON.stringify(out,null,2)+'\n');fs.renameSync(t+'.tmp',t);
console.log(JSON.stringify({tracks:out.tracks.length,issues:out.issues,reconciliation:out.supabase_reconciliation},null,2));
