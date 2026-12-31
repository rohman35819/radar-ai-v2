#!/usr/bin/env node
/**
 * DISPOSABLE-DB end-to-end chain proof: public W1 data → real ICT detector →
 * W1 bridge enqueue → durable ACCEPTED decision (labelled drill trade plan) →
 * Risk sizing → paper entry → staged TP/SL exits → ledger + PnL.
 *
 * The ICT result is REAL (public Binance spot W1 klines). The Quant trade plan
 * is an explicitly labelled TECHNICAL_DRILL_FIXTURE: no genuine Quant signal
 * existed at the time of the run, and no threshold is changed. This proves
 * chain mechanics, not a profitable strategy or a live signal.
 *
 * No credentials, private account, exchange order, testnet order, withdrawal,
 * production migration or deploy. Rp0.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const connection = process.env.RADAR_TEST_PG_URL || '';
if (!connection) throw new Error('RADAR_TEST_PG_URL is required');
let target;
try { target = new URL(connection); } catch { throw new Error('RADAR_TEST_PG_URL must be a PostgreSQL URI'); }
if (!['localhost', '127.0.0.1'].includes(target.hostname) || !/test/i.test(target.pathname.replace(/^\//, ''))) {
  throw new Error('refusing non-disposable database');
}
const psql = (sql, tuplesOnly = false) => execFileSync('psql', [
  connection, '-X', '-q', '-v', 'ON_ERROR_STOP=1',
  ...(tuplesOnly ? ['-A', '-t'] : []), '-c', sql,
], { encoding: 'utf8' }).trim();
const literal = (value) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const textArray = (values) => `ARRAY[${values.map((v) => `'${String(v).replaceAll("'", "''")}'`).join(',')}]::text[]`;
const fetchJson = (url) => JSON.parse(execFileSync('curl', ['-sS', '--max-time', '25',
  '-H', 'accept: application/json', url], { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 }));

const { detectIctSetup } = await import('../supabase/functions/nexus-quant-agent/ict.js');
const { sizeAcceptedDecision } = await import('../src/paper/decision-sizing.mts');
const { normaliseProposalFile } = await import('../src/paper/proposal-source.mts');
const { PAPER_MVP_CONFIG, requirePaperMvpConfig } = await import('../src/paper/mvp-config.mts');
const config = requirePaperMvpConfig(PAPER_MVP_CONFIG);

// --- 1. REAL public W1 data → REAL ICT detector ---------------------------
const symbol = 'BTCUSDT';
const intervalMs = 604800000;
const now = Date.now();
const rows = fetchJson(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1w&limit=300`);
if (!Array.isArray(rows) || rows.length < 60) throw new Error('PUBLIC_W1_KLINES_INVALID');
const candles = rows.map((row) => ({ openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
  low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6]) }))
  .filter((c) => c.closeTime < now && c.openTime > 0);
const ict = detectIctSetup({ candles, timeframe: 'W1', now });
if (ict.status !== 'SIGNAL_READY') throw new Error(`ICT_W1_NO_SIGNAL:${ict.reason}:${ict.confluenceScore}`);
const closedAt = ict.closedCandleAt;

// --- 2. Seed disposable DB exactly as the CI smoke does, but committed ----
psql(`select public.nexus_set_runtime_controls(true,false,false,1::smallint,1::smallint,0::numeric,
  'w1-chain-drill','enable proposal-only W1 chain drill')`);
psql(`update nexus.agents set capability_manifest=capability_manifest || '{"propose_signal":true}'::jsonb
  where division_code='04' and name='Quant Trading Agent' and status='approved'
    and permission_profile_id in ('quant-proposal-only-v1','quant-research-readonly-v1')`);
psql(`update nexus.tasks set status='succeeded',lease_owner=null,lease_expires_at=null,
  output_ref='superseded w1 chain drill' where task_type='quant.analyze'
  and requested_by='system:ict-quant-bridge' and status='queued'`);
const scanTask = psql(`select public.nexus_enqueue_task('quant.analyze','w1-chain-drill',
  'w1-chain-drill-scan','{"symbol":"BTCUSDT","timeframe":"W1"}',0::smallint)::text`, true);
psql(`update nexus.tasks set status='succeeded',output_ref='w1_chain_drill_scan',
  lease_owner=null,lease_expires_at=null where id='${scanTask}'::uuid`);
const scanId = psql(`insert into nexus.quant_ict_scans(task_id,timeframe,candidate_count,metadata)
  values('${scanTask}'::uuid,'W1',1,'{"fixture":"w1-chain-drill-public-spot-ict"}'::jsonb)
  returning id::text`, true);
const resultId = psql(`insert into nexus.quant_ict_scan_results(
    scan_id,symbol,timeframe,status,bias,confluence_score,setup_types,last_price,closed_candle_at,details)
  values('${scanId}'::uuid,'${symbol}','W1','SIGNAL_READY','${ict.bias}',${ict.confluenceScore},
    ${textArray(ict.setupTypes)},${ict.lastPrice},'${closedAt}'::timestamptz,
    '{"chain":"real-public-w1-ict","quant_plan":"TECHNICAL_DRILL_FIXTURE"}'::jsonb)
  returning id::text`, true);

// --- 3. W1 enqueue via the additive migration 0022 function ---------------
const enqueue = JSON.parse(psql(`select public.nexus_enqueue_due_ict_quant_tasks(clock_timestamp())::text`, true));
if (enqueue.status !== 'ok' || Number(enqueue.enqueued) < 1) throw new Error(`W1_ENQUEUE_FAILED:${JSON.stringify(enqueue)}`);
// The generic claim RPC only admits healthcheck/ingest tasks; Quant tasks are
// leased by the Quant runtime itself. Lease this fenced task the same way.
const claimed = psql(`select id::text from nexus.tasks
  where requested_by='system:ict-quant-bridge' and status='queued'
    and (input_ref::jsonb->>'ict_result_id')='${resultId}'
  order by created_at desc limit 1`, true);
if (!claimed) throw new Error('CLAIM_FAILED');
psql(`update nexus.tasks set status='claimed',lease_owner='w1-chain-drill',
  lease_expires_at=clock_timestamp()+interval '5 minutes',fencing_token=fencing_token+1,
  attempt_count=1 where id='${claimed}'::uuid and status='queued'`);
const taskInfo = psql(`select fencing_token::text||'|'||(input_ref::jsonb->>'ict_result_id')
  from nexus.tasks where id='${claimed}'::uuid`, true).split('|');
const token = Number(taskInfo[0]);
if (taskInfo[1] !== resultId || !Number.isInteger(token) || token < 1) throw new Error('CLAIM_INVALID');
if (psql(`select public.nexus_start_task('${claimed}'::uuid,'w1-chain-drill',${token},90)`, true) !== 't') {
  throw new Error('START_FAILED');
}

// --- 4. Durable ACCEPTED decision with a labelled drill trade plan --------
const direction = ict.bias === 'BEARISH' ? 'SHORT' : 'LONG';
const sign = direction === 'LONG' ? 1 : -1;
const plan = { direction, reference_entry: 100,
  stop_loss: 100 - sign * 2, tp1: 100 + sign * 2, tp2: 100 + sign * 4, tp3: 100 + sign * 6,
  risk_reward: { tp1: 1, tp2: 2, tp3: 3 } };
const quantResult = {
  schema_version: 'quant-agent-result.v1', status: 'analysis_complete', symbol, timeframe: 'W1',
  data_kind: 'TECHNICAL_DRILL_FIXTURE', generated_at: new Date().toISOString(),
  reference_price: 100, source: 'public_spot_w1_real_ict_labeled_drill_plan',
  signal: { signal_state: 'SIGNAL_READY', direction: plan.direction, trade_plan: plan, blockers: [] },
  snapshot: { composite_alpha_score: sign * 0.8 },
  proposal: plan, safety: { orders_created: false, live_trading: false, withdrawal: false },
};
const decisionRaw = psql(`select public.nexus_record_ict_quant_decision(${resultId},'${claimed}'::uuid,
  'w1-chain-drill',${token},'quant-engine-b45-v1',${literal(quantResult)})::text`, true);
const decision = JSON.parse(decisionRaw);
if (decision.status !== 'recorded' || decision.decision_status !== 'ACCEPTED') {
  throw new Error(`DECISION_NOT_ACCEPTED:${decisionRaw}`);
}
const replay = JSON.parse(psql(`select public.nexus_record_ict_quant_decision(${resultId},'${claimed}'::uuid,
  'w1-chain-drill',${token},'quant-engine-b45-v1',${literal(quantResult)})::text`, true));
if (replay.status !== 'existing') throw new Error('DECISION_REPLAY_NOT_IDEMPOTENT');
const row = JSON.parse(psql(`select row_to_json(d)::text from nexus.quant_ict_quant_decisions d
  where d.id='${decision.decision_id}'::uuid`, true));

// --- 5. Risk sizing + paper adapter --------------------------------------
const sized = sizeAcceptedDecision(row, config, { current_exposure: 0 });
if (!sized.ok) throw new Error(`RISK_SIZING_FAILED:${sized.reasons.join(',')}`);
const normalised = normaliseProposalFile(sized.decision, sized.decision?.trade_plan?.applied_filters);
if (!normalised.ok) throw new Error(`PAPER_PROPOSAL_REJECTED:${normalised.reasons.join(',')}`);
// Marks must occur strictly after the virtual entry fill timestamp.
const at = Date.now() + 5000;
const mark = (price, offset) => ({ price: Number(price.toFixed(8)), at: at + offset });
// W1 closed candles are days old by design; the real paper risk gate correctly
// refuses stale signals. This is a labelled technical drill, so its evaluation
// timestamp is refreshed while provenance still binds to the decision key.
const proposal = { ...normalised.proposal, as_of: new Date().toISOString(),
  source_type: 'TECHNICAL_DRILL_FIXTURE', real_signal: false,
  marks: [mark(100 + sign * 1, 0), mark(plan.tp1 + sign * 0.1, 1000), mark(100 + sign * 3.5, 2000),
    mark(plan.tp2 + sign * 0.1, 3000), mark(100 + sign * 5.5, 4000),
    mark(plan.tp3 + sign * 0.1, 5000), mark(100 + sign * 7, 6000)] };

const dir = path.resolve(process.env.RADAR_DRILL_DIR || '/data/data/com.termux/files/usr/tmp/opencode/w1-chain-drill');
await mkdir(dir, { recursive: true });
// Start from a clean local paper state so the idempotency replay of a previous
// drill does not mask this run's entry.
for (const name of ['paper-state.json', 'paper-control.json', 'paper-intents.json', 'paper-fills.json',
  'paper-cycle-commits.json', 'paper-audit.json', 'paper-staged-state.json', 'paper-staged-events.json',
  'run-report.json', 'proposal.json', 'chain-evidence.json']) {
  await rm(path.join(dir, name), { force: true });
}
const proposalFile = path.join(dir, 'proposal.json');
await writeFile(proposalFile, `${JSON.stringify(proposal, null, 2)}\n`, 'utf8');
const reportRaw = execFileSync(process.execPath,
  [path.join(REPO, 'scripts/paper-mvp.mjs'), '--mode=run', `--proposal-file=${proposalFile}`, `--dir=${dir}`],
  { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
const report = JSON.parse(reportRaw);

// --- 6. Assertions: atomic balance, no duplicate partial exits, safety ----
const stages = (report.staged_events || []).map((event) => event.stage);
const uniqueStages = new Set(stages);
if (report.status !== 'COMPLETED') throw new Error(`PAPER_RUN_NOT_COMPLETED:${report.status}`);
if (!plan || uniqueStages.size !== stages.length) throw new Error('DUPLICATE_PARTIAL_EXIT');
for (const stage of ['TP1', 'TP2', 'TP3']) if (!uniqueStages.has(stage)) throw new Error(`MISSING_${stage}`);
const realised = Number(report.ledger?.realised_pnl_usd);
const equity = Number(report.ledger?.equity_usd);
const fees = Number(report.ledger?.fees_usd);
const slippage = Number(report.ledger?.slippage_usd);
const balanced = report.reconciliation?.balanced === true;
const openPositions = report.ledger?.open_positions ?? [];
if (![realised, equity, fees, slippage].every(Number.isFinite) || !balanced
  || Array.isArray(openPositions) && openPositions.length !== 0
  || Math.abs(equity - (config.starting_equity_usd + realised)) > 1e-6) {
  throw new Error('LEDGER_RECONCILIATION_INVALID');
}
const safety = report.safety || {};
for (const key of ['paper_only', 'live_trading', 'execute_trade', 'withdraw']) {
  if (!(key === 'paper_only' ? safety[key] === true : safety[key] === false)) throw new Error(`SAFETY_${key}`);
}
if (safety.autonomy_stage !== 1 || safety.daily_budget_usd !== 0
  || safety.exchange_orders_submitted !== 0 || safety.testnet_orders_submitted !== 0) {
  throw new Error('SAFETY_CONTROLS_INVALID');
}
psql(`select public.nexus_finish_task('${claimed}'::uuid,'w1-chain-drill',${token},true,'w1_chain_drill',null)`);

const evidence = {
  schema_version: 'w1-chain-drill-evidence.v1', generated_at: new Date().toISOString(),
  data_kind: 'REAL_PUBLIC_W1_ICT + TECHNICAL_DRILL_FIXTURE_QUANT_PLAN',
  limitations: ['Quant trade plan is a labelled technical drill fixture, NOT a real Quant signal',
    'Public spot W1 klines (data-api.binance.vision), not USDM futures; labelled as such',
    'No production migration apply, Edge deploy, worker activation, order or withdrawal'],
  ict: { status: ict.status, score: ict.confluenceScore, bias: ict.bias, closed_candle_at: closedAt,
    last_price: ict.lastPrice, setup_types: ict.setupTypes },
  bridge: { enqueue: enqueue, w1_task_id: claimed, ict_result_id: resultId },
  decision: { status: decision.status, decision_status: decision.decision_status, reason_codes: decision.reason_codes,
    replay_status: replay.status, trade_plan: row.trade_plan },
  risk: sized.decision?.risk_budget ?? null,
  paper: { status: report.status, notional_usd: proposal.notional_usd, quantity: proposal.quantity,
    staged_events: stages, closed_stages: report.staged_plan?.closed_stages ?? [],
    closed_stage_status: report.staged_plan?.status ?? null,
    realised_pnl_usd: realised, equity_usd: equity, fees_usd: fees, slippage_usd: slippage,
    reconciliation_balanced: balanced, open_positions: openPositions.length },
  safety,
};
const evidencePath = path.join(dir, 'chain-evidence.json');
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ verdict: 'PASS', evidence: evidencePath, ict_score: ict.confluenceScore,
  decision: decision.decision_status, replay: replay.status, staged_events: stages,
  realised_pnl_usd: realised, equity_usd: equity, fees_usd: fees, slippage_usd: slippage,
  reconciliation_balanced: balanced, open_positions: openPositions.length, safety }, null, 2));
