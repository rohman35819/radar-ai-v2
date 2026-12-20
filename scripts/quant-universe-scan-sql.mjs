#!/usr/bin/env node
/** Generate idempotent SQL to persist checkpoint results into Supabase. */
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CP = path.join(ROOT, 'docs/quant/universe-scan-checkpoint.json');
const OUT = path.join(ROOT, 'docs/quant/universe-scan-persist.sql');
const cp = JSON.parse(fs.readFileSync(CP, 'utf8'));
cp.persisted_batches = cp.persisted_batches || [];
const rows = [];
for (const [symbol, r] of Object.entries(cp.terminal)) {
  const batchId = r.batch_id || cp.last_batch_id || 'unknown';
  rows.push({
    provenance_ref: `quant-universe:${batchId}:${symbol}:${r.timeframe}:${r.engine_version}`,
    batch_id: batchId, symbol, timeframe: r.timeframe, terminal_status: r.terminal_status,
    signal_state: r.signal_state, composite_alpha_score: r.composite_alpha_score,
    risk_filter_strength: r.risk_filter_strength, blockers: r.blockers || [], reason_codes: r.reason_codes || [],
    market_context: r.market_context || {}, closed_at: r.closed_at, evaluated_at: r.evaluated_at,
    duration_ms: r.duration_ms || 0, error_code: r.error_code, engine_version: r.engine_version,
    thresholds: r.thresholds || cp.thresholds,
  });
}
const chunks = [];
for (let i = 0; i < rows.length; i += 100) chunks.push(rows.slice(i, i + 100));
const sql = `-- Generated from docs/quant/universe-scan-checkpoint.json (rows=${rows.length})\n`
  + chunks.map((c) => `select public.nexus_record_quant_universe_scan_batch('${JSON.stringify(c).replace(/'/g, "''")}'::jsonb);\n`).join('');
fs.writeFileSync(OUT, sql);
console.log(JSON.stringify({ rows: rows.length, statements: chunks.length }, null, 2));
