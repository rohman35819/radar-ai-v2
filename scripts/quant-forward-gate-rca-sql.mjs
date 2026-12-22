#!/usr/bin/env node
/** Idempotent persistence of forward gate RCA evidence. */
import fs from 'node:fs';import path from 'node:path';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-forward-gate-rca-20261223.json'),'utf8'));
const stamp=(e.generated_at||'2026-12-23T00:00:00.000Z').slice(0,10);
const scope={kind:'forward_gate_rca',combinations:e.combinations,bars_evaluated:e.bars_evaluated,
 lookback_bars_per_combo:e.lookback_bars_per_combo,thresholds:e.thresholds};
const metrics={gate_failure_counts:e.gate_failure_counts,method_counts:e.method_counts,
 warmup_adequacy:e.warmup_adequacy,conflict_stats:e.conflict_stats,generated_at:e.generated_at};
const ref=`quant-gate-rca:${stamp}`;
const sql=`insert into nexus.quant_research_evaluations(provenance_ref,scope,metrics,sample_count) values (`+
 `'${ref}','${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
 `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${e.bars_evaluated})`+
 ` on conflict (provenance_ref) do nothing;\n`;
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-forward-gate-rca-persist.sql'),sql);
console.log('ref',ref,'samples',e.bars_evaluated);
