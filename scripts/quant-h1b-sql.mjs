#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-h1b-evidence-20261223.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-23T00:00:00.000Z').slice(0,10);
const scope={kind:'quant_h1b',protocol_sha:e.protocol_sha,leakage:e.leakage,
 tasks:e.phaseA.tasks,completed:e.phaseA.completed,candidates:e.phaseB.candidates};
const metrics={phaseA_totals:e.phaseA.totals,score_distribution:e.phaseA.score_distribution,
 phaseA_by_split:e.phaseA.by_split,phaseB:{eligible_count:e.phaseB.eligible_count,
 rejected_count:e.phaseB.rejected_count,requestCount:e.phaseB.requestCount,samples:e.phaseB.samples,
 signals:e.phaseB.signals,rejected:e.phaseB.rejected},generated_at:e.generated_at};
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-h1b:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${e.phaseA.totals.samples+e.phaseB.samples})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-h1b-persist.sql'),sql);
console.log('ref','quant-h1b:'+stamp);
