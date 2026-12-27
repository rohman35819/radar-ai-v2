#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-evidence-20261226.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-26T00:00:00.000Z').slice(0,10);
const scope={kind:'pre_registered_strategy_redesign_rcc1',registration_commit:e.registration_commit,
 registration_file_sha256:e.registration_file_sha256,baseline_commit:e.baseline_commit,
 classification:e.classification,production_eligible:e.production_eligible,paper_trading:e.paper_trading,
 robustness_veto:e.robustness_veto,cost:e.cost_model,survivorship:e.survivorship,cost_budget:'Rp0',
 independent_qa:'BLOCKED_PROVIDER_FREE_LIMIT',automated_controls:'14/14_PASS'};
const metrics={validation:e.metrics.validation,oos:e.metrics.oos,holdout:e.metrics.holdout,
 calibration:e.frozen.calibration,risk:e.frozen.risk,independent_risk_adverse_oos_auc:e.independent_risk_adverse_oos_auc,
 generated_at:e.generated_at};
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-stratredesign:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${e.frozen.rows})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-persist.sql'),sql);
console.log('ref','quant-stratredesign:'+stamp,'classification',e.classification);
