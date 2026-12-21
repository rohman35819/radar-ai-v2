#!/usr/bin/env node
/** Idempotent SQL persistence for walk-forward validation results. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const ev=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-walkforward-evidence-20261221.json'),'utf8'));
const stamp=(ev.generated_at||'2026-12-21T00:00:00.000Z').slice(0,10), lines=['-- Walk-forward validation results (idempotent)',''];
for(const [method,splits] of Object.entries(ev.summary)) for(const [split,m] of Object.entries(splits)){
  const ref=`quant-wf:${method}:${split}:${stamp}`;
  const scope={kind:'quant_walk_forward',method,split,dataset:ev.dataset,archive_audit:ev.archive_audit};
  lines.push(`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
    `'${ref}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
    `'${JSON.stringify({...m,generated_at:ev.generated_at}).replace(/'/g,"''")}'::jsonb,${m.bars})`+
    ` on conflict (provenance_ref) do nothing;`);
}
const calRef=`quant-wf-calibration:${stamp}`;
lines.push(`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
  `'${calRef}','${JSON.stringify({kind:'confidence_calibration',method:'current'}).replace(/'/g,"''")}'::jsonb,`+
  `'${JSON.stringify({...ev.calibration,generated_at:ev.generated_at}).replace(/'/g,"''")}'::jsonb,`+
  `${ev.calibration.current_only.samples}) on conflict (provenance_ref) do nothing;`);
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-walkforward-persist.sql'),lines.join('\n')+'\n');
console.log('statements',Object.keys(ev.summary).length*2+1);
