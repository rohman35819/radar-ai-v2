#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-structural-alpha-evidence-20261224.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-24T00:00:00.000Z').slice(0,10);
const scope={kind:'structural_alpha_ablation',protocol_sha:e.protocol_sha,leakage:e.leakage,
 alpha_formula_count:e.alpha_formula_count,parts:e.parts};
const metrics={calibration:e.calibration,stages:e.stages,forward:e.forward,generated_at:e.generated_at};
const samples=e.stages.stage1_alpha_only.oos.decisions+e.stages.stage3_alpha_calibration_independent_risk.oos.decisions;
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-struct:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${samples})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-structural-alpha-persist.sql'),sql);
console.log('ref','quant-struct:'+stamp);
