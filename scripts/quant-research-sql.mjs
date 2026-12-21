#!/usr/bin/env node
/** Generate idempotent Supabase persistence SQL for strategy research evidence. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ev = JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-research-evidence.json'),'utf8'));
const lines = ['-- Quant strategy research evaluations (provenance, idempotent)',''];
for (const [method, splits] of Object.entries(ev.report)) {
  for (const [split, r] of Object.entries(splits)) {
    const ref = `quant-research:${method}:${split}:${ev.dataset.months.join('-')}`;
    const scope = { kind:'quant_strategy_research', method, split, symbols:ev.dataset.symbols,
      thresholds:ev.methodology };
    const metrics = { ...r, generated_at:ev.generated_at };
    lines.push(`select nexus.nexus_record_paper_evaluation('system:quant-research','${ref}',`+
      `'${JSON.stringify(scope).replace(/'/g,"''")}'::jsonb,`+
      `'${JSON.stringify(metrics).replace(/'/g,"''")}'::jsonb,${r.bars});`);
  }
}
const out = path.join(ROOT,'docs/quant/quant-research-persist.sql');
fs.writeFileSync(out, lines.join('\n')+'\n');
console.log('statements',Object.keys(ev.report).length*2);
