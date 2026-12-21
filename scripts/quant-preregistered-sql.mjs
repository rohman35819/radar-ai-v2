#!/usr/bin/env node
/** Idempotent SQL persistence for pre-registered experiment results. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const ev=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-preregistered-evidence-20261222.json'),'utf8'));
const stamp=(ev.generated_at||'2026-12-22T00:00:00.000Z').slice(0,10),lines=['-- Pre-registered experiment (idempotent)',''];
for(const [method,splits] of Object.entries(ev.summary)) for(const [split,m] of Object.entries(splits)){
  const ref=`quant-prereg:${method}:${split}:${stamp}`;
  const scope={kind:'quant_preregistered',protocol_sha:ev.protocol_sha,method,split,dataset:ev.dataset};
  lines.push(`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
    `'${ref}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
    `'${JSON.stringify({...m,generated_at:ev.generated_at}).replace(/'/g,"''")}'::jsonb,${m.bars})`+
    ` on conflict (provenance_ref) do nothing;`);
}
const ref=`quant-prereg-calibration:${stamp}`;
lines.push(`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
  `'${ref}','${JSON.stringify({kind:'quant_preregistered_calibration',protocol_sha:ev.protocol_sha}).replace(/'/g,"''")}'::jsonb,`+
  `'${JSON.stringify({...ev.calibration,generated_at:ev.generated_at}).replace(/'/g,"''")}'::jsonb,${ev.calibration.samples_oos})`+
  ` on conflict (provenance_ref) do nothing;`);
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-preregistered-persist.sql'),lines.join('\n')+'\n');
console.log('statements',Object.keys(ev.summary).length*2+1);
