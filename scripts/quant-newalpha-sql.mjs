#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-newalpha-evidence-20261225.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-25T00:00:00.000Z').slice(0,10);
const scope={kind:'new_alpha_source_research',protocol_sha:e.protocol_sha,verdict:e.verdict,
 coverage:e.coverage,selected:e.frozen_selection.selected,combined_keys:e.frozen_selection.combined.keys};
const metrics={validation:e.metrics.main.validation,oos:e.metrics.main.oos,holdout:e.metrics.main.holdout,
 agg_oos:e.metrics.agg.oos,book_rows:e.coverage.book_rows,generated_at:e.generated_at};
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'quant-newalpha:${stamp}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${e.coverage.rows})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-newalpha-persist.sql'),sql);
console.log('ref','quant-newalpha:'+stamp);
