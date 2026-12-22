#!/usr/bin/env node
/** Idempotent persistence of calibration v2 metadata and results. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const ev=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-evidence-20261222.json'),'utf8'));
const meta=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/delisted-universe-audit-20261222.json'),'utf8'));
const auditSha=crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,'docs/quant/delisted-universe-audit-20261222.json'))).digest('hex');
const stamp=(ev.generated_at||'2026-12-22T00:00:00.000Z').slice(0,10),lines=['-- Calibration v2 (idempotent)',''];
const ins=(ref,scope,metrics,samples)=>lines.push(`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'${ref}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify({...metrics,generated_at:ev.generated_at}).replace(/'/g,"''")}'::jsonb,${samples})`+
 ` on conflict (provenance_ref) do nothing;`);
ins(`quant-calib-dataset:${stamp}`,{kind:'delisted_universe_audit',audit_sha256:auditSha,
 source:meta.source,counts:meta.counts,ambiguous_identity:meta.ambiguous_identity},
 {...meta.counts,ambiguous_identity:meta.ambiguous_identity,cohort_size:meta.cohort_size,total_keys:meta.total_keys},meta.cohort_size);
for(const [method,splits] of Object.entries(ev.summary)) for(const [split,m] of Object.entries(splits))
 ins(`quant-calib:${method}:${split}:${stamp}`,{kind:'calibration_v2',protocol_sha:ev.protocol_sha,method,split,
  symbol_disjoint:ev.split.symbol_disjoint,split_symbols:ev.split},m,m.bars);
ins(`quant-calib-model:${stamp}`,{kind:'calibration_v2_model',protocol_sha:ev.protocol_sha},
 {...ev.calibration,samples:ev.samples},ev.samples.oos);
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-calibration-v2-persist.sql'),lines.join('\n')+'\n');
console.log('statements',lines.length-2);
