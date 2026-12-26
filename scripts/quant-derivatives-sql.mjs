#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-derivatives-alpha-evidence-20261226.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-26T00:00:00.000Z').slice(0,10);
const scope={kind:'derivatives_positioning_funding_alpha',protocol_sha:e.protocol_sha,
 classification:e.classification,production_eligible:e.production_eligible,paper_trading:e.paper_trading,
 robustness_veto:e.robustness_veto,coverage:e.coverage,selected:e.frozen_selection.selected,cost:'Rp0'};
const metrics={validation:e.metrics[12].validation.preregistered,oos:e.metrics[12].oos.preregistered,
 oos_paper_parity:e.metrics[12].oos.paper_parity,holdout:e.metrics[12].holdout.preregistered,
 horizon_robustness:Object.fromEntries([6,24].map(H=>[H,e.metrics[H].oos.preregistered])),
 declared_formulas:e.declared_formulas,independent_risk_oos_auc:e.independent_risk_oos_auc,
 oos_trade_stats:e.oos_trade_stats,generated_at:e.generated_at};
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-derivatives:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${e.coverage.rows})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-derivatives-alpha-persist.sql'),sql);
console.log('ref','quant-derivatives:'+stamp,'classification',scope.classification);
