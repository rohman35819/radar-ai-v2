#!/usr/bin/env node
/** Idempotent SQL for extended forward validation results. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ev = JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-forward-extended-20261221.json'),'utf8'));
const stamp = ev.generated_at.slice(0,10);
const lines=['-- Extended forward validation (provenance, idempotent)',''];
for (const [method,m] of Object.entries(ev.summary)) {
  const ref=`quant-forward:${method}:${stamp}`;
  const scope={kind:'quant_forward_validation',method,combinations:ev.combinations,
    lookback_bars_per_combo:ev.lookback_bars_per_combo,horizon_bars:ev.horizon_bars,
    thresholds:ev.thresholds,costs:ev.costs,symbols:'10 USD-M',timeframes:['M30','H1','H4']};
  lines.push(`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
    `'${ref}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
    `'${JSON.stringify({...m,generated_at:ev.generated_at}).replace(/'/g,"''")}'::jsonb,${m.samples})`+
    ` on conflict (provenance_ref) do nothing;`);
}
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-forward-persist.sql'),lines.join('\n')+'\n');
console.log('statements',Object.keys(ev.summary).length);
