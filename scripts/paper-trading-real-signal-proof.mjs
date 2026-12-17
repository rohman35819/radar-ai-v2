#!/usr/bin/env node
/**
 * Paper Trading closure proof from a REAL Quant signal on REAL public klines.
 *
 * The signal fixture is a recorded historical output of the real QuantFormulaEngine
 * on checksummed public Binance spot klines; it is re-evaluated at runtime before
 * any paper entry. Marks are taken from subsequent real closed candles. No order,
 * testnet order, private account, withdrawal or production write exists here.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const imp = (rel) => import(new URL(rel, `file://${ROOT}/`).href);

const { createDefaultEngine } = await imp('src/quant/quantEngine.ts');
const { selectExternalBenchmark } = await imp('src/quant/benchmark-input.mts');
const { PAPER_MVP_CONFIG, requirePaperMvpConfig } = await imp('src/paper/mvp-config.mts');
const { createPaperDurableStore } = await imp('src/paper/durable-store.mts');
const { PaperTaskRunner } = await imp('src/paper/task-runner.mts');
const { createEngineBackedPaperExecutor } = await imp('src/paper/paper-cycle-executor.mts');
const { MemoryWorkerRpc } = await imp('src/apm/worker-path.mts');
const { validateProposalLevels, createStagedExitLedger } = await imp('src/paper/staged-exit.mts');

const CONFIG = requirePaperMvpConfig(PAPER_MVP_CONFIG);
const fixturePath = path.resolve(process.env.PAPER_SIGNAL_FIXTURE
  || path.join(ROOT, 'test/fixtures/paper-real-quant-signal.json'));
const dir = path.resolve(process.env.PAPER_PROOF_DIR
  || path.join(ROOT, 'data/paper-trading-real-signal-proof'));
let fixture;
try {
  fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
} catch (error) {
  if ((error).code === 'ENOENT') {
    console.log(JSON.stringify({ mode: 'real-signal-paper-cycle', status: 'NO_REAL_SIGNAL_FIXTURE',
      reason: 'No genuine Quant SIGNAL_READY at unchanged 0.65/0.60 gates; no fixture or synthetic signal was created.' }));
    process.exit(0);
  }
  throw error;
}

const digest = `${fixture.candles.length}-${createHash('sha256')
  .update(JSON.stringify(fixture.candles)).digest('hex')}`;
if (digest !== fixture.sha256) throw new Error('REAL_SIGNAL_FIXTURE_CHECKSUM_INVALID');
if (!fixture.source.startsWith('https://data-api.binance.vision/')) throw new Error('REAL_SIGNAL_SOURCE_INVALID');

const nodeFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (p, t) => import('node:fs/promises').then((fs) => fs.rename(p, t)),
  mkdir: (p) => mkdir(p, { recursive: true }),
};

function toCandle(row) {
  return { openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
    low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]) };
}

/** Re-run the real engine at the recorded signal bar; never trust the fixture score. */
const candles = fixture.candles.map(toCandle);
const benchmark = selectExternalBenchmark({ symbol: fixture.symbol,
  series: { BTCUSDT: candles, ETHUSDT: candles } });
if (!benchmark) throw new Error('REAL_SIGNAL_BENCHMARK_UNAVAILABLE');
const point = {
  symbol: fixture.symbol, timeframe: fixture.timeframe,
  candles: candles.slice(0, fixture.signal_index + 1),
  benchmarkCandles: benchmark.benchmarkCandles.slice(0, fixture.signal_index + 1),
  peerCandles: Object.fromEntries(Object.entries(benchmark.peerCandles)
    .map(([k, v]) => [k, v.slice(0, fixture.signal_index + 1)])),
  ticker: { symbol: fixture.symbol, bidPrice: fixture.price * 0.99995, bidQty: 2,
    askPrice: fixture.price * 1.00005, askQty: 2 },
  orderBook: { bids: Array.from({ length: 10 }, (_, i) => ({ price: fixture.price * (1 - 0.0001 * (i + 1)), qty: 2 })),
    asks: Array.from({ length: 10 }, (_, i) => ({ price: fixture.price * (1 + 0.0001 * (i + 1)), qty: 2 })) },
  now: candles[fixture.signal_index].openTime + 3_600_000,
};
const engine = createDefaultEngine();
const evaluation = engine.evaluateAll(point);
const score = Number(evaluation.compositeAlphaScore);
if (evaluation.direction !== fixture.direction || Math.abs(score - fixture.score) > 1e-9) {
  throw new Error(`REAL_SIGNATURE_REPLAY_MISMATCH:${evaluation.direction}:${score}`);
}
if (evaluation.direction === 'NEUTRAL' || Math.abs(score) < CONFIG.signal_threshold) {
  throw new Error('REAL_SIGNAL_NOT_QUALIFIED');
}

const sign = evaluation.direction === 'LONG' ? 1 : -1;
const round = (v) => Math.round(v * 1e8) / 1e8;
const notional = CONFIG.starting_equity_usd * CONFIG.max_exposure;
const proposal = {
  symbol: fixture.symbol, side: evaluation.direction, direction: evaluation.direction,
  composite_alpha_score: score, as_of: new Date(point.now).toISOString(),
  reference_price: fixture.price, provenance_ref: fixture.provenance_ref,
  quantity: round(notional / fixture.price), notional_usd: notional,
  stop_loss_price: round(fixture.price * (1 - sign * CONFIG.stop_loss_pct)),
  tp1_price: round(fixture.price * (1 + sign * CONFIG.take_profit[0].pct)),
  tp2_price: round(fixture.price * (1 + sign * CONFIG.take_profit[1].pct)),
  tp3_price: round(fixture.price * (1 + sign * CONFIG.take_profit[2].pct)),
  source_type: 'REAL_PUBLIC_QUANT_SIGNAL', real_signal: true, marks: [],
};

const validation = validateProposalLevels(proposal, CONFIG);
if (!validation.ok) throw new Error(`REAL_SIGNAL_LEVELS_REJECTED:${validation.reasons.join(',')}`);

const taskId = createHash('sha256').update(fixture.provenance_ref).digest('hex').slice(0, 8)
  + '-' + '4' + 'abc-8abc-' + '123456789012';
const store = createPaperDurableStore({ dir, fs: nodeFs });
await store.initialize();
await store.setControl({ paused: false, kill_switch: false }, 'paper-real-signal-proof',
  'isolated internal simulation; production controls untouched');
const rpc = new MemoryWorkerRpc({
  controls: { worker_enabled: true, paused: false, kill_switch: false,
    autonomy_stage: 1, daily_budget_usd: 0, max_concurrency: 1 },
  claimTypes: ['paper.cycle'],
});
rpc.enqueue({ task_id: taskId, task_type: 'paper.cycle', autonomy_stage: 'observe', max_attempts: 3 });
const executor = createEngineBackedPaperExecutor({ store, engineConfig: {
  startingEquityUsd: CONFIG.starting_equity_usd, maxActivePositions: 1, cooldownMs: 0,
  minMarginUsd: 1, minFractionWhenConfirmed: 0.05, maxMarginFractionPerTrade: 0.5,
  minBookLiquidityUsd: 1, maxSpreadBps: 50, requireOrderBook: true,
  signalThreshold: CONFIG.signal_threshold, maxDataAgeMs: 120_000, leverage: CONFIG.leverage,
  feeBpsPerSide: CONFIG.fee_bps_per_side, slippageBpsPerSide: CONFIG.slippage_bps_per_side,
  takeProfitPct: 0.5, stopLossPct: 0.5, useAtrTakeProfit: false,
} });
const runner = new PaperTaskRunner({ rpc, store, executor, worker_id: 'paper-real-signal-proof',
  max_exposure: CONFIG.max_exposure, fee_bps: CONFIG.fee_bps_per_side,
  slippage_bps: CONFIG.slippage_bps_per_side });
const signal = { task_id: taskId, symbol: proposal.symbol, direction: proposal.direction,
  compositeAlphaScore: score, reference_price: proposal.reference_price, as_of: proposal.as_of,
  provenance_ref: proposal.provenance_ref, valid: true };
const entry = await runner.run(signal);
if (entry.status !== 'completed') throw new Error(`REAL_SIGNAL_ENTRY_FAILED:${entry.status}:${entry.reasons.join(',')}`);
const fills = await store.listFills();
const entryFill = fills.find((f) => f.intent_id === taskId);
if (!entryFill || fills.filter((f) => f.intent_id === taskId).length !== 1) {
  throw new Error('REAL_SIGNAL_ENTRY_FILL_INVALID');
}

const staged = createStagedExitLedger({ dir, fs: nodeFs, config: CONFIG });
const actualEntry = entryFill.execution_price;
const ladder = (price) => ({
  stop_loss_price: round(price * (1 - sign * CONFIG.stop_loss_pct)),
  tp1_price: round(price * (1 + sign * CONFIG.take_profit[0].pct)),
  tp2_price: round(price * (1 + sign * CONFIG.take_profit[1].pct)),
  tp3_price: round(price * (1 + sign * CONFIG.take_profit[2].pct)),
});
const levels = ladder(actualEntry);
await staged.open({ ...validation.plan, id: `${taskId}:staged`, entry_price: actualEntry,
  entry_quantity: entryFill.quantity, notional_usd: entryFill.notional_usd ?? actualEntry * entryFill.quantity,
  entry_fee_usd: entryFill.fee_usd, ...levels, opened_at: entryFill.timestamp });

// Subsequent REAL closed candles provide marks. High then low exercises TP then SL paths.
const marks = [];
for (let i = fixture.signal_index + 1; i < Math.min(candles.length, fixture.signal_index + 80); i += 1) {
  const c = candles[i];
  marks.push({ price: c.high, at: c.closeTime }, { price: c.low, at: c.closeTime });
}
let events = [];
for (const mark of marks) {
  const emitted = await staged.applyMark(mark.price, mark.at, proposal.provenance_ref);
  events = events.concat(emitted);
  if ((await staged.recover())?.status !== 'OPEN') break;
}
const finalState = await staged.recover();
if (!finalState || finalState.status === 'OPEN') throw new Error('REAL_SIGNAL_POSITION_NOT_CLOSED');
const stages = events.map((e) => e.stage);
if (new Set(stages).size !== stages.length) throw new Error('REAL_SIGNAL_DUPLICATE_EXIT_EVENT');
if (!['TP1', 'TP2', 'TP3', 'SL'].some((s) => stages.includes(s))) throw new Error('REAL_SIGNAL_NO_EXIT_EVENT');

// Restart recovery: rebuild both stores from disk and verify the same durable facts.
const store2 = createPaperDurableStore({ dir, fs: nodeFs });
await store2.initialize();
const staged2 = createStagedExitLedger({ dir, fs: nodeFs, config: CONFIG });
const recovered = await staged2.recover();
const recoveredEvents = staged2.getEvents();
if (!recovered || recovered.plan.id !== `${taskId}:staged`
  || JSON.stringify(recoveredEvents) !== JSON.stringify(events)
  || (await store2.listFills()).length !== fills.length) throw new Error('REAL_SIGNAL_RESTART_RECOVERY_FAILED');

// Replay the same task: no second fill, no duplicate staged event.
rpc.enqueue({ task_id: taskId, task_type: 'paper.cycle', autonomy_stage: 'observe', max_attempts: 3 });
const replay = await runner.run(signal);
if (replay.status !== 'replayed' && replay.status !== 'no_action') {
  throw new Error(`REAL_SIGNAL_REPLAY_NOT_IDEMPOTENT:${replay.status}:${replay.reasons.join(',')}`);
}
const fillsAfterReplay = await store2.listFills();
if (fillsAfterReplay.filter((f) => f.intent_id === taskId).length !== 1) throw new Error('REAL_SIGNAL_REPLAY_DUPLICATED_FILL');

const report = {
  mode: 'real-signal-paper-cycle', generated_at: new Date().toISOString(),
  source: fixture.source, sha256: fixture.sha256, symbol: fixture.symbol, timeframe: fixture.timeframe,
  signal: { as_of: proposal.as_of, direction: proposal.direction, score,
    engine_direction: evaluation.direction, engine_score: score, threshold: CONFIG.signal_threshold },
  entry: { task_id: taskId, execution_price: actualEntry, quantity: entryFill.quantity,
    notional_usd: fills[0].notional_usd },
  protection: levels, exit_stages: stages, exit_event_count: events.length,
  final_status: finalState.status, restart_recovery: 'PASS', replay_status: replay.status,
  safety: { paper_only: true, live_trading: false, execute_trade: false, withdraw: false,
    autonomy_stage: 1, daily_budget_usd: 0, exchange_orders_submitted: 0, testnet_orders_submitted: 0,
    production_controls_modified: false },
};
await writeFile(path.join(dir, 'real-signal-report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
