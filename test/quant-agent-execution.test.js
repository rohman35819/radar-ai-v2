'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const runtimeSource = fs.readFileSync(path.join(root, 'supabase/functions/nexus-agent-runtime/index.ts'), 'utf8');
const quantAgentSource = fs.readFileSync(path.join(root, 'supabase/functions/nexus-quant-agent/index.ts'), 'utf8');
const { buildQuantSignal } = require('../supabase/functions/nexus-quant-agent/signal.js');

async function loadFuturesFetch() {
  return import('../supabase/functions/nexus-quant-agent/quant/futures-fetch.ts');
}

const INTERVAL_MS = 300000;
const NOW = Date.UTC(2027, 0, 2, 4, 20, 0);

function makeCandles(count = 300, { badIndex = -1, gapIndex = -1 } = {}) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const openTime = NOW - (count - i) * INTERVAL_MS - INTERVAL_MS;
    const drift = Math.sin(i / 9) * 40 + Math.cos(i / 23) * 25;
    const open = 49000 + drift;
    const close = 49000 + Math.sin((i + 1) / 9) * 40 + Math.cos((i + 1) / 23) * 25;
    const high = Math.max(open, close) + 12;
    const low = Math.min(open, close) - 12;
    const volume = 100 + i;
    const closeTime = openTime + INTERVAL_MS - 1;
    if (i === badIndex) rows.push([openTime, 'NaN', String(high), String(low), String(close), String(volume), closeTime]);
    else if (i === gapIndex) rows.push([openTime + INTERVAL_MS, String(open), String(high), String(low), String(close), String(volume), closeTime + INTERVAL_MS]);
    else rows.push([openTime, String(open), String(high), String(low), String(close), String(volume), closeTime]);
  }
  return rows;
}

function validTicker() {
  return { bidPrice: '49999.0', bidQty: '12.5', askPrice: '50001.0', askQty: '11.2' };
}

function validDepth() {
  return {
    bids: Array.from({ length: 10 }, (_, i) => [String(49999 - i), String(2 + i)]),
    asks: Array.from({ length: 10 }, (_, i) => [String(50001 + i), String(2 + i)]),
  };
}

function baseSnapshot(overrides = {}) {
  return {
    formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.25, samples: 25 })),
    riskFilterStrength: 0.82,
    compositeAlphaScore: 0.71,
    direction: 'LONG',
    diagnostics: { atr: 100, microstructure: { spreadPass: true, liquidityPass: true, spreadBps: 1.5, totalDepthUsd: 500000 } },
    ...overrides,
  };
}

test('PROD-01: deployed BTC M5 quant.analyze succeeds through real engine and deployed detail contract', async () => {
  const { createDefaultEngine } = await import('../supabase/functions/nexus-quant-agent/quant/quantEngine.ts');
  const { parseCandles, parseTicker, parseOrderBook } = await loadFuturesFetch();
  const candles = parseCandles(makeCandles(300), INTERVAL_MS, NOW, 300);
  assert.equal(candles.length, 300, 'deployed CANDLE_FETCH_LIMIT=300 must be preserved');
  const ticker = parseTicker(validTicker(), 'BTCUSDT');
  const orderBook = parseOrderBook(validDepth());
  const engine = createDefaultEngine();
  const snapshot = engine.evaluateAll({
    symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: candles,
    peerCandles: { BTCUSDT: candles, ETHUSDT: candles }, ticker, orderBook, now: NOW,
  });
  const signal = buildQuantSignal({
    snapshot, candles, ticker, now: NOW, intervalMs: INTERVAL_MS, warmupBars: 20,
    signalThreshold: 0.65, minimumRiskFilter: 0.6, atrMultiplier: 1.8, stopLossPct: 0.015, tickSize: '0.10',
  });
  assert.equal(signal.safety.live_trading, false);
  assert.equal(signal.safety.withdrawal, false);
  assert.equal(signal.safety.orders_created, false);
  const detail = 'quant.analyze:' + JSON.stringify({
    symbol: 'BTCUSDT', timeframe: 'M5', as_of: signal.as_of,
    direction: signal.direction, composite_alpha_score: signal.composite_alpha_score,
    risk_filter_strength: signal.risk_filter_strength, signal_state: signal.signal_state,
    diagnostics: snapshot.diagnostics, trade_plan: signal.trade_plan, safety: signal.safety,
  });
  const payload = JSON.parse(detail.slice('quant.analyze:'.length));
  assert.equal(payload.symbol, 'BTCUSDT');
  assert.equal(payload.timeframe, 'M5');
  assert.equal(payload.safety.orders_created, false);
  assert.ok(detail.length <= 1900);
});

test('PROD-02: empty, incomplete and invalid candle/ticker/depth payloads are rejected explicitly', async () => {
  const { parseCandles, parseTicker, parseOrderBook } = await loadFuturesFetch();
  assert.throws(() => parseCandles([], INTERVAL_MS, NOW, 300), /INSUFFICIENT_CLOSED_CANDLES/);
  assert.throws(() => parseCandles(null, INTERVAL_MS, NOW, 300), /KLINE_SCHEMA_INVALID/);
  assert.throws(() => parseCandles(makeCandles(119), INTERVAL_MS, NOW, 300), /INSUFFICIENT_CLOSED_CANDLES/);
  assert.throws(() => parseCandles(makeCandles(130, { badIndex: 50 }), INTERVAL_MS, NOW, 300), /KLINE_VALUE_INVALID/);
  assert.throws(() => parseCandles(makeCandles(130, { gapIndex: 50 }), INTERVAL_MS, NOW, 300), /KLINE_INTERVAL_GAP/);
  const withOpenBar = makeCandles(130);
  withOpenBar[withOpenBar.length - 1][6] = NOW + 1000;
  assert.equal(parseCandles(withOpenBar, INTERVAL_MS, NOW, 300).length, 129);
  assert.throws(() => parseTicker({ bidPrice: '10', askPrice: '9' }, 'BTCUSDT'), /BOOK_TICKER_INVALID/);
  assert.throws(() => parseOrderBook({ bids: [], asks: validDepth().asks }), /ORDER_BOOK_INVALID/);
});

test('PROD-03: bounded retry honors capped Retry-After and fails closed on source failure', async () => {
  const { fetchJson, FUTURES_MAX_RETRIES, FUTURES_ATTEMPT_TIMEOUT_MS, MAX_FUTURES_FETCH_BUDGET_MS } = await loadFuturesFetch();
  assert.ok(MAX_FUTURES_FETCH_BUDGET_MS < 35000);
  const sleeps = [];
  const sleepImpl = async (ms) => { sleeps.push(ms); };
  let calls = 0;
  const okServer = http.createServer((req, res) => {
    calls += 1;
    if (calls === 1) {
      res.writeHead(429, { 'retry-after': '60', 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', code: 'QUANT_BINANCE_LOCAL_RATE_LIMITED' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => okServer.listen(0, '127.0.0.1', resolve));
  try {
    const payload = await fetchJson(`http://127.0.0.1:${okServer.address().port}/fapi/v1/klines`, '/fapi/v1/klines', { sleepImpl, log: () => {} });
    assert.deepEqual(payload, { ok: true });
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [3000]);
  } finally {
    await new Promise((resolve) => okServer.close(resolve));
  }
  const failServer = http.createServer((req, res) => {
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'error', code: 'QUANT_BINANCE_UNAVAILABLE' }));
  });
  await new Promise((resolve) => failServer.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(
      fetchJson(`http://127.0.0.1:${failServer.address().port}/fapi/v1/klines`, '/fapi/v1/klines', { sleepImpl: async () => {}, log: () => {} }),
      /PUBLIC_MARKET_DATA_UNAVAILABLE/,
    );
  } finally {
    await new Promise((resolve) => failServer.close(resolve));
  }
  await assert.rejects(
    fetchJson('http://127.0.0.1:1/fapi/v1/klines', '/fapi/v1/klines', {
      fetchImpl: async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; },
      sleepImpl: async () => {}, log: () => {},
    }),
    /PUBLIC_MARKET_DATA_TIMEOUT/,
  );
  assert.equal(FUTURES_MAX_RETRIES, 2);
  assert.equal(FUTURES_ATTEMPT_TIMEOUT_MS, 8000);
});

test('PROD-04: Quant Gate 0.65/0.60 and safety contract cannot be bypassed', () => {
  const candles = [{ openTime: 1_700_000_000_000 }];
  const ticker = { bidPrice: 49999, askPrice: 50001 };
  const base = { snapshot: baseSnapshot(), candles, ticker, now: 1_700_000_070_000, intervalMs: 60_000, tickSize: '0.10', signalThreshold: 0.65, minimumRiskFilter: 0.6 };
  assert.equal(buildQuantSignal(base).signal_state, 'SIGNAL_READY');
  assert.equal(buildQuantSignal({ ...base, snapshot: baseSnapshot({ compositeAlphaScore: 0.6499 }) }).trade_plan, null);
  assert.equal(buildQuantSignal({ ...base, snapshot: baseSnapshot({ riskFilterStrength: 0.5999 }) }).trade_plan, null);
  assert.equal(buildQuantSignal({ ...base, snapshot: baseSnapshot({ direction: 'NEUTRAL' }) }).trade_plan, null);
  assert.equal(buildQuantSignal({ ...base, now: 1_700_000_500_000 }).trade_plan, null);
  assert.equal(buildQuantSignal({ ...base, snapshot: baseSnapshot({ formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.25, samples: 3 })) }) }).signal_state, 'WARMUP_REQUIRED');
});

test('PROD-05: reconciled production source keeps every deployed function, RPC, task type and module', () => {
  assert.ok(runtimeSource.includes('const QUANT_AGENT_TIMEOUT_MS = 35000;'));
  assert.ok(runtimeSource.includes('"quant_agent_execution_failed:" + code'));
  assert.ok(runtimeSource.includes('"QUANT_AGENT_TIMEOUT"'));
  assert.ok(runtimeSource.includes('task_type_not_allowed'));
  for (const fn of [
    'division-executors.mjs', 'task-evaluation.mjs', 'futures-source.mts',
    '../nexus-quant-agent/ict.js', '../nexus-quant-agent/universe.js',
    '../../../src/paper/decision-sizing.mts', '../../../src/paper/mvp-config.mts', '../../../src/paper/proposal-source.mts',
  ]) assert.ok(runtimeSource.includes(fn), 'missing production import: ' + fn);
  for (const taskType of ['system.healthcheck', 'knowledge.ingest', 'quant.analyze', 'quant.universe_scan', 'division.audit', 'division.research', 'orchestration.handoff', 'paper.cycle', 'paper.monitor']) {
    assert.ok(runtimeSource.includes('"' + taskType + '"'), 'missing production task type: ' + taskType);
  }
  for (const rpc of ['nexus_store_ict_universe_scan', 'nexus_enqueue_paper_proposal', 'nexus_paper_mvp_monitor_cycle', 'nexus_paper_mvp_open_plan_with_fill', 'nexus_save_task_result', 'nexus_record_ict_quant_decision', 'nexus_record_worker_tick']) {
    assert.ok(runtimeSource.includes(rpc), 'missing production RPC: ' + rpc);
  }
  assert.ok(quantAgentSource.includes('const CANDLE_FETCH_LIMIT = 300;'), '300-candle requirement must be preserved');
  assert.ok(quantAgentSource.includes('nexus_load_quant_formula_history') && quantAgentSource.includes('nexus_save_quant_formula_history'));
  assert.ok(quantAgentSource.includes('selectExternalBenchmark'));
  assert.ok(quantAgentSource.includes('"W1"'));
  assert.match(quantAgentSource, /import \{ fetchJson, isKnownFuturesError, parseCandles, parseOrderBook, parseTicker \} from "\.\/quant\/futures-fetch\.ts"/);
  assert.doesNotMatch(quantAgentSource, /placeOrder|createOrder|withdraw\(/);
});

test('PROD-06: canonical nexus queue retry, dead-letter and duplicate task idempotency (disposable PostgreSQL)', { skip: !process.env.RADAR_TEST_PG_URL }, async () => {
  const { execFileSync } = require('node:child_process');
  const psql = (sql) => execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-q', '-X', process.env.RADAR_TEST_PG_URL], { input: sql, encoding: 'utf8' });
  const out = psql(fs.readFileSync(path.join(root, 'supabase/nexus-migrations/tests/20270102_quant_analyze_retry_idempotency_smoke.sql'), 'utf8'));
  assert.match(out, /QUANT_RETRY_DEAD_LETTER_IDEMPOTENCY_OK/);
});
