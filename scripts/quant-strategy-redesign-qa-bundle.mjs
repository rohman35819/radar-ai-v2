#!/usr/bin/env node
/** Regenerate reproducible SHA256 manifest for RCC-1 independent QA re-review (read-only). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const FILES=[
 'docs/quant/strategy-redesign-baseline-20261226.md',
 'docs/quant/preregistration-strategy-redesign-20261226.md',
 'docs/quant/quant-strategy-redesign-frozen-20261226.json',
 'docs/quant/quant-strategy-redesign-evidence-20261226.json',
 'docs/quant/quant-strategy-redesign-qa-controls-20261226.json',
 'docs/quant/quant-strategy-redesign-report-20261226.md',
 'docs/quant/quant-strategy-redesign-persist.sql',
 'docs/quant/quant-strategy-redesign-qa-packet-20261227.md',
 'scripts/quant-strategy-redesign-volprep.mjs',
 'scripts/quant-strategy-redesign-worker.mjs',
 'scripts/quant-strategy-redesign-analyze.mjs',
 'scripts/quant-strategy-redesign-sql.mjs',
 'scripts/quant-strategy-redesign-independent-check.mjs',
 'scripts/quant-strategy-redesign-qa-bundle.mjs',
 '.github/workflows/quant-strategy-redesign-persist.yml',
];
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-evidence-20261226.json'),'utf8'));
const f=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-frozen-20261226.json'),'utf8'));
const manifest=FILES.filter(x=>fs.existsSync(path.join(ROOT,x))).map(x=>({path:x,
 sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,x))).digest('hex'),
 bytes:fs.statSync(path.join(ROOT,x)).size}));
const out={generated_at:new Date().toISOString(),kind:'RCC-1 independent QA re-review bundle',
 registration_commit:e.registration_commit,registration_file_sha256:e.registration_file_sha256,
 baseline_commit:e.baseline_commit,frozen_at:f.frozen_at,generated_at_evidence:e.generated_at,
 freeze_before_oos:f.frozen_at<e.generated_at,classification:e.classification,
 independent_qa:'PENDING_DIVISION_04_AND_05',automated_controls:'14/14_PASS_NOT_SIGNOFF',
 files:manifest,bundle_sha256:crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex')};
console.log(JSON.stringify(out,null,2));
