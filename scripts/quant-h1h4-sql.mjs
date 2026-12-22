#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-h1h4-evidence-20261223.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-23T00:00:00.000Z').slice(0,10);
const scope={kind:'h1h4_factorial',protocol_sha:e.protocol_sha,leakage:e.leakage,
 real_microstructure:e.real_microstructure,tasks:e.tasks,completed_tasks:e.completed_tasks};
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-h1h4:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify({results:e.results,part_errors:e.part_errors,generated_at:e.generated_at}).replace(/'/g,"''")}'::jsonb,${e.completed_tasks})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-h1h4-persist.sql'),sql);
console.log('ref','quant-h1h4:'+stamp);
