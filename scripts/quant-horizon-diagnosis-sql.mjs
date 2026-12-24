#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-horizon-diagnosis-evidence-20261225.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-25T00:00:00.000Z').slice(0,10);
const scope={kind:'directional_horizon_diagnosis',protocol_sha:e.protocol_sha,
 label_audit:e.label_audit,frozen_horizon:e.horizon_selection.frozen_horizon,horizons:e.horizons};
const metrics={calibration:e.calibration,frozen_horizon_oos:e.frozen_horizon_oos,
 by_horizon_oos:Object.fromEntries(Object.entries(e.by_horizon).map(([k,v])=>[k,v.oos])),generated_at:e.generated_at};
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-horizon:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${e.frozen_horizon_oos.decisions})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-horizon-diagnosis-persist.sql'),sql);
console.log('ref','quant-horizon:'+stamp);
