#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-h2h3-evidence-20261223.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-23T00:00:00.000Z').slice(0,10);
const scope={kind:'quant_h2h3',protocol_sha:e.protocol_sha,leakage:e.leakage,universe:e.universe,
 parts:e.parts,checksums_verified:e.checksums_verified};
const metrics={by_split:e.by_split,regimes:e.regimes,point_in_time:e.point_in_time,generated_at:e.generated_at};
const total=Object.values(e.by_split).reduce((a,b)=>a+b.decisions,0);
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-h2h3:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${total})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-h2h3-persist.sql'),sql);
console.log('ref','quant-h2h3:'+stamp,'samples',total);
