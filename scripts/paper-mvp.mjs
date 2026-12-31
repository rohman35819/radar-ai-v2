#!/usr/bin/env node
/**
 * RADAR AI V2 Paper Trading MVP — runnable, paper-only simulation driver.
 *
 * Reuses the existing QuantFormulaEngine, PaperExecutionEngine, PaperTaskRunner,
 * MemoryWorkerRpc and PaperDurableStore. It has no exchange client, no API keys,
 * no order submission and no production control writes.
 *
 * Modes:
 *   node scripts/paper-mvp.mjs --mode=scan
 *   node scripts/paper-mvp.mjs --mode=run [--proposal-file=FILE] [--dir=DIR]
 *   node scripts/paper-mvp.mjs --mode=drill [--variant=tp|sl] [--dir=DIR]
 *   node scripts/paper-mvp.mjs --mode=report --dir=DIR
 */
'use strict';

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
const { computePositionLedger, reconcileLedger } = await imp('src/paper/accounting.mts');
const { validateProposalLevels, createStagedExitLedger } = await imp('src/paper/staged-exit.mts');
const { reconcileStagedPaperState } = await imp('src/paper/staged-reconcile.mts');
const { normaliseProposalFile } = await imp('src/paper/proposal-source.mts');

const CONFIG = requirePaperMvpConfig(PAPER_MVP_CONFIG);
const TIMEFRAMES = { M15: '15m', M30: '30m', H1: '1h', H4: '4h' };
const INTERVAL_MS = { '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '4h': 14_400_000 };
const SYMBOLS = ['BTCUSDT', 'ETHUSDT'];
const ENGINE_CONFIG = {
  startingEquityUsd: CONFIG.starting_equity_usd, maxActivePositions: 1, cooldownMs: 0,
  minMarginUsd: 1, minFractionWhenConfirmed: 0.05, maxMarginFractionPerTrade: 0.5,
  minBookLiquidityUsd: 1, maxSpreadBps: 50, requireOrderBook: true,
  signalThreshold: CONFIG.signal_threshold, maxDataAgeMs: 120_000, leverage: CONFIG.leverage,
  feeBpsPerSide: CONFIG.fee_bps_per_side, slippageBpsPerSide: CONFIG.slippage_bps_per_side,
  takeProfitPct: 0.5, stopLossPct: 0.5, useAtrTakeProfit: false,
};

function args() {
  const out = {};
  for (const arg of process.argv.slice(2)) {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    out[key] = rest.length > 0 ? rest.join('=') : true;
  }
  return out;
}

const nodeFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (p, t) => import('node:fs/promises').then((fs) => fs.rename(p, t)),
  mkdir: (p) => mkdir(p, { recursive: true }),
};

async function fetchKlines(symbol, interval) {
  const url = `${CONFIG.public_data_base}/klines?symbol=${symbol}&interval=${interval}&limit=250`;
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`PUBLIC_DATA_HTTP_${response.status}`);
  const raw = await response.json();
  if (!Array.isArray(raw)) throw new Error('KLINE_SCHEMA_INVALID');
  return raw.filter((row) => Number(row[6]) < Date.now()).map((row) => ({
    openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
    low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]),
  }));
}

function marketFrom(candles, index, symbol) {
  const candle = candles[index];
  const price = candle.close;
  return {
    snapshot: { evaluatedAt: candle.openTime + 3_600_000 },
    marketData: {
      symbol,
      ticker: { symbol, bidPrice: price * 0.99995, bidQty: 2, askPrice: price * 1.00005, askQty: 2 },
      orderBook: {
        bids: Array.from({ length: 10 }, (_, i) => ({ price: price * (1 - 0.0001 * (i + 1)), qty: 2 })),
        asks: Array.from({ length: 10 }, (_, i) => ({ price: price * (1 + 0.0001 * (i + 1)), qty: 2 })),
      },
      lastPrice: price, updatedAt: candle.openTime + 3_600_000,
    },
    price,
    asOf: new Date(candle.openTime + 3_600_000).toISOString(),
  };
}

/** Warm the real QuantFormulaEngine on real public candles and look for a qualifying proposal. */
async function scanPublic() {
  const datasets = {};
  for (const [tf, interval] of Object.entries(TIMEFRAMES)) {
    const [btc, eth] = await Promise.all([fetchKlines('BTCUSDT', interval), fetchKlines('ETHUSDT', interval)]);
    datasets[tf] = { btc, eth, interval };
  }
  const observations = [];
  const candidates = [];
  for (const [tf, data] of Object.entries(datasets)) {
    const { btc, eth, interval } = data;
    for (const symbol of SYMBOLS) {
      if (btc.length < 120 || eth.length < 120) continue;
      const benchmark = selectExternalBenchmark({ symbol, series: { BTCUSDT: btc, ETHUSDT: eth } });
      if (!benchmark) continue;
      const engine = createDefaultEngine();
      const series = symbol === 'BTCUSDT' ? btc : eth;
      let maxAbsScore = 0;
      let maxAt = '';
      let readyCount = 0;
      let last = null;
      for (let i = 120; i <= series.length; i += 1) {
        const point = marketFrom(series, i - 1, symbol);
        const slice = series.slice(0, i);
        const dirs = last?.formulas?.filter((f) => f.role === 'SIGNAL' || f.role === 'RET') ?? [];
        last = engine.evaluateAll({
          symbol, timeframe: tf, candles: slice,
          benchmarkCandles: benchmark.benchmarkCandles.slice(0, Math.min(i, benchmark.benchmarkCandles.length)),
          peerCandles: Object.fromEntries(Object.entries(benchmark.peerCandles)
            .map(([peer, values]) => [peer, values.slice(0, Math.min(i, values.length))])),
          ticker: point.marketData.ticker, orderBook: point.marketData.orderBook,
          now: point.snapshot.evaluatedAt,
        });
        const score = Number(last.compositeAlphaScore);
        if (Number.isFinite(score) && Math.abs(score) > maxAbsScore) {
          maxAbsScore = Math.abs(score);
          maxAt = point.asOf;
        }
        readyCount = dirs.filter((f) => f.raw !== null && f.samples >= 20).length;
        if (last.direction !== 'NEUTRAL' && Math.abs(score) >= CONFIG.signal_threshold) {
          candidates.push({
            symbol, timeframe: tf, as_of: point.asOf, direction: last.direction,
            composite_alpha_score: score, reference_price: point.price,
            provenance_ref: createHash('sha256').update(`${symbol}:${tf}:${point.asOf}:${score}`).digest('hex'),
            engine_ready_formulas: readyCount,
          });
        }
      }
      observations.push({
        symbol, timeframe: tf, bars: series.length, interval,
        latest_as_of: marketFrom(series, series.length - 1, symbol).asOf,
        latest_price: series.at(-1).close,
        latest_direction: last?.direction ?? 'NEUTRAL',
        latest_score: Number((last?.compositeAlphaScore ?? 0).toFixed(6)),
        max_abs_score: Number(maxAbsScore.toFixed(6)),
        max_score_at: maxAt,
        candidate_count: candidates.filter((c) => c.symbol === symbol && c.timeframe === tf).length,
      });
    }
  }
  return {
    source: 'binance-public-spot-klines', base: CONFIG.public_data_base,
    scanned_at: new Date().toISOString(),
    signal_threshold: CONFIG.signal_threshold,
    observations,
    candidates,
  };
}

function uuidFromSeed(seed) {
  const hex = createHash('sha256').update(String(seed)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function ladderFor(side, entry) {
  const sign = side === 'LONG' ? 1 : -1;
  return {
    stop_loss_price: Math.round(entry * (1 - sign * CONFIG.stop_loss_pct) * 1e8) / 1e8,
    tp1_price: Math.round(entry * (1 + sign * CONFIG.take_profit[0].pct) * 1e8) / 1e8,
    tp2_price: Math.round(entry * (1 + sign * CONFIG.take_profit[1].pct) * 1e8) / 1e8,
    tp3_price: Math.round(entry * (1 + sign * CONFIG.take_profit[2].pct) * 1e8) / 1e8,
  };
}

async function writeJson(dir, name, value) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function executeCycle({ dir, proposal, marks, sourceType, realSignal }) {
  const taskId = uuidFromSeed(proposal.provenance_ref || JSON.stringify(proposal));
  const validation = validateProposalLevels(proposal, CONFIG);
  if (!validation.ok) return { status: 'PROPOSAL_LEVELS_REJECTED', reasons: validation.reasons };
  const store = createPaperDurableStore({ dir, fs: nodeFs });
  await store.initialize();
  await store.setControl({ paused: false, kill_switch: false }, 'paper-mvp-local',
    'isolated local paper-only simulation; production controls untouched');
  const rpc = new MemoryWorkerRpc({
    controls: { worker_enabled: true, paused: false, kill_switch: false,
      autonomy_stage: 1, daily_budget_usd: 0, max_concurrency: 1 },
    claimTypes: ['paper.cycle'],
  });
  rpc.enqueue({ task_id: taskId, task_type: 'paper.cycle', autonomy_stage: 'observe', max_attempts: 3 });
  const executor = createEngineBackedPaperExecutor({ store, engineConfig: ENGINE_CONFIG });
  const runner = new PaperTaskRunner({
    rpc, store, executor, worker_id: 'paper-mvp-local',
    max_exposure: CONFIG.max_exposure, fee_bps: CONFIG.fee_bps_per_side,
    slippage_bps: CONFIG.slippage_bps_per_side,
  });
  const signal = {
    task_id: taskId, symbol: proposal.symbol, direction: proposal.direction,
    compositeAlphaScore: proposal.composite_alpha_score ?? 0.9,
    reference_price: proposal.reference_price, as_of: proposal.as_of,
    provenance_ref: proposal.provenance_ref, valid: true,
  };
  const entryResult = await runner.run(signal);
  if (entryResult.status !== 'completed') {
    return { status: 'ENTRY_NOT_EXECUTED', entry_result: entryResult, task_id: taskId };
  }
  const entryFill = (await store.listFills()).find((f) => f.intent_id === taskId);
  if (!entryFill) return { status: 'ENTRY_FILL_MISSING', task_id: taskId };
  // The engine is authoritative for the actual fill; rebuild the ladder around
  // that execution price so staged quantities and marks stay consistent.
  const actualEntry = entryFill.execution_price;
  const actualLadder = ladderFor(validation.plan.side, actualEntry);
  const plan = {
    ...validation.plan,
    id: `${taskId}:staged`,
    entry_price: actualEntry,
    entry_quantity: entryFill.quantity,
    notional_usd: entryFill.notional_usd ?? actualEntry * entryFill.quantity,
    entry_fee_usd: entryFill.fee_usd,
    stop_loss_price: actualLadder.stop_loss_price,
    tp1_price: actualLadder.tp1_price,
    tp2_price: actualLadder.tp2_price,
    tp3_price: actualLadder.tp3_price,
    opened_at: entryFill.timestamp,
  };
  const staged = createStagedExitLedger({ dir, fs: nodeFs, config: CONFIG });
  await staged.open(plan);
  const stagedEvents = [];
  let markIndex = 0;
  for (const mark of marks) {
    markIndex += 1;
    const events = await staged.applyMark(mark.price, mark.at, proposal.provenance_ref);
    for (const event of events) {
      const intentId = `${taskId}:staged:${event.stage}`;
      await store.recordIntent({
        idempotency_key: `${intentId}:exit`, intent_id: intentId, symbol: event.symbol,
        side: 'EXIT', reference_price: event.mark_price, quantity: event.quantity,
        created_at: event.closed_at, provenance_ref: event.provenance_ref, status: 'recorded',
      });
      await store.recordFill({
        fill_id: event.event_id, intent_id: intentId, symbol: event.symbol, side: 'EXIT',
        quantity: event.quantity, reference_price: event.mark_price,
        execution_price: event.execution_price, fee_usd: event.fee_usd,
        slippage_usd: event.slippage_usd, realized_pnl_usd: event.gross_pnl_usd,
        position_id: plan.id, timestamp: event.closed_at, provenance_ref: event.provenance_ref,
      });
      stagedEvents.push({ ...event, mark_index: markIndex });
    }
  }
  const fills = (await store.listFills()).slice()
    .sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
  const marksBySymbol = { [proposal.symbol]: marks.at(-1)?.price ?? proposal.reference_price };
  const ledger = computePositionLedger(fills, marksBySymbol, CONFIG.starting_equity_usd);
  const reconciliation = reconcileLedger(await store.listIntents(), fills);
  const durable = await store.load();
  let engineState = durable?.state ?? null;
  if (stagedEvents.length > 0) {
    if (!engineState) return { status: 'STAGED_STATE_MISSING', task_id: taskId };
    try {
      engineState = reconcileStagedPaperState({
        state: engineState,
        staged: staged.getState(),
        events: stagedEvents,
        equityUsd: ledger.equity_usd,
        realisedPnlUsd: ledger.realised_pnl_usd,
        lastEvaluatedAt: (() => {
          const raw = marks.at(-1)?.at;
          return typeof raw === 'number' ? raw : Date.parse(String(raw ?? new Date().toISOString()));
        })(),
      });
      await store.save(engineState);
      await store.appendAudit({
        id: `${taskId}:staged:reconciled`,
        timestamp: new Date().toISOString(),
        event: 'paper.staged.reconciled',
        actor: 'paper-mvp-local',
        detail: `equity:${ledger.equity_usd};realised:${ledger.realised_pnl_usd};legs:${stagedEvents.length}`,
      });
    } catch (error) {
      return { status: 'STAGED_RECONCILE_FAILED',
        reason: error instanceof Error ? error.message : String(error), task_id: taskId };
    }
  }
  return {
    status: 'COMPLETED', task_id: taskId, source_type: sourceType, real_signal: realSignal,
    proposal, entry_result: entryResult, entry_fill: entryFill,
    staged_plan: staged.getState(), staged_events: stagedEvents,
    ledger, reconciliation,
    engine_state: engineState,
    audit: await store.listAudit(), worker_audits: rpc.audits,
    safety: {
      paper_only: true, live_trading: false, execute_trade: false, withdraw: false,
      autonomy_stage: 1, daily_budget_usd: 0, exchange_orders_submitted: 0,
      testnet_orders_submitted: 0, production_controls_modified: false,
    },
  };
}

async function main() {
  const opts = args();
  const mode = String(opts.mode ?? 'scan');
  const dir = path.resolve(String(opts.dir ?? path.join(ROOT, 'data', 'paper-mvp', 'latest')));
  if (mode === 'scan') {
    const scan = await scanPublic();
    await writeJson(dir, 'scan.json', scan);
    console.log(JSON.stringify({ mode, candidates: scan.candidates.length, observations: scan.observations }, null, 2));
    return;
  }
  if (mode === 'report') {
    console.log(await readFile(path.join(dir, 'run-report.json'), 'utf8'));
    return;
  }
  if (mode === 'run') {
    if (opts['proposal-file']) {
      const parsed = JSON.parse(await readFile(path.resolve(String(opts['proposal-file'])), 'utf8'));
      const explicitFilters = opts['filters-file']
        ? JSON.parse(await readFile(path.resolve(String(opts['filters-file'])), 'utf8'))
        : undefined;
      // Defence in depth: re-validate any carried applied_filters at the paper
      // engine entry point so off-tick/off-step proposals never reach execution.
      const filters = explicitFilters ?? parsed.applied_filters ?? parsed.trade_plan?.applied_filters;
      const normalised = normaliseProposalFile(parsed, filters);
      if (!normalised.ok) {
        const report = { mode, status: 'PROPOSAL_REJECTED', reasons: normalised.reasons,
          generated_at: new Date().toISOString(), trades: 0 };
        await writeJson(dir, 'run-report.json', report);
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      const proposal = normalised.proposal;
      const marks = proposal.marks;
      const result = await executeCycle({ dir, proposal, marks,
        sourceType: proposal.source_type, realSignal: proposal.real_signal });
      await writeJson(dir, 'run-report.json', { mode, generated_at: new Date().toISOString(), config: CONFIG, ...result });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const scan = await scanPublic();
    await writeJson(dir, 'scan.json', scan);
    if (scan.candidates.length === 0) {
      const report = {
        mode, status: 'NO_VALIDATED_PROPOSAL', generated_at: new Date().toISOString(),
        reason: 'No real quant bar reached direction != NEUTRAL with |composite_alpha_score| >= threshold.',
        signal_threshold: CONFIG.signal_threshold, scanned_combinations: scan.observations.length,
        best_observed_score: Math.max(...scan.observations.map((o) => o.max_abs_score)),
        observations: scan.observations, virtual_balance_usd: CONFIG.starting_equity_usd,
        trades: 0, exchange_orders_submitted: 0,
        safety: { paper_only: true, live_trading: false, execute_trade: false, withdraw: false,
          autonomy_stage: 1, daily_budget_usd: 0 },
      };
      await writeJson(dir, 'run-report.json', report);
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const candidate = scan.candidates.at(-1);
    const ladder = ladderFor(candidate.direction, candidate.reference_price);
    const proposal = { ...candidate, ...ladder,
      symbol: candidate.symbol, side: candidate.direction,
      quantity: (CONFIG.starting_equity_usd * CONFIG.max_exposure) / candidate.reference_price,
      notional_usd: CONFIG.starting_equity_usd * CONFIG.max_exposure,
      source_type: 'REAL_PUBLIC_QUANT_SIGNAL', real_signal: true, marks: [] };
    const result = await executeCycle({ dir, proposal, marks: [], sourceType: proposal.source_type, realSignal: true });
    await writeJson(dir, 'run-report.json', { mode, generated_at: new Date().toISOString(), config: CONFIG, scan, ...result });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (mode === 'drill') {
    const variant = String(opts.variant ?? 'tp');
    const entry = 100;
    const ladder = ladderFor('LONG', entry);
    const notional = CONFIG.starting_equity_usd * CONFIG.max_exposure;
    const proposal = {
      symbol: 'BTCUSDT', side: 'LONG', direction: 'LONG', composite_alpha_score: 0.9,
      as_of: new Date().toISOString(), reference_price: entry,
      provenance_ref: `TECHNICAL_DRILL_FIXTURE_${variant.toUpperCase()}`,
      quantity: notional / entry, notional_usd: notional, ...ladder,
      source_type: 'TECHNICAL_DRILL_FIXTURE', real_signal: false,
    };
    const now = Date.now();
    const marks = variant === 'sl'
      ? [{ price: 98.5, at: now }, { price: 98.0, at: now + 1000 }]
      : [{ price: 101, at: now }, { price: ladder.tp1_price + 0.1, at: now + 1000 },
         { price: 103.5, at: now + 2000 }, { price: ladder.tp2_price + 0.1, at: now + 3000 },
         { price: 105.5, at: now + 4000 }, { price: ladder.tp3_price + 0.1, at: now + 5000 },
         { price: 107, at: now + 6000 }];
    const result = await executeCycle({ dir, proposal, marks, sourceType: proposal.source_type, realSignal: false });
    await writeJson(dir, 'run-report.json', { mode, variant, generated_at: new Date().toISOString(), config: CONFIG, ...result });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  throw new Error(`UNKNOWN_MODE:${mode}`);
}

main().catch((error) => {
  console.error(`PAPER_MVP_FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
