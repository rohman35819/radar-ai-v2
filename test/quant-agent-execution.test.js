'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const runtimeSource = fs.readFileSync(path.join(root, 'supabase/functions/nexus-agent-runtime/index.ts'), 'utf8');
const quantAgentSource = fs.readFileSync(path.join(root, 'supabase/functions/nexus-quant-agent/index.ts'), 'utf8');

const {
  formatQuantOutput,
} = require('../supabase/functions/nexus-agent-runtime/quant-output.js');
const { buildQuantSignal } = require('../supabase/functions/nexus-quant-agent/signal.js');

async function loadFuturesFetch() {
  return import('../supabase/functions/nexus-quant-agent/quant/futures-fetch.ts');
}

const INTERVAL_MS = 300000;
const NOW = Date.UTC(2027, 0, 2, 4, 20, 0);

function makeCandles(count = 250, { badIndex = -1, gapIndex = -1 } = {}) {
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
  const bids = Array.from({ length: 10 }, (_, i) => [String(49999 - i), String(2 + i)]);
  const asks = Array.from({ length: 10 }, (_, i) => [String(50001 + i), String(2 + i)]);
  return { bids, asks };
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

function analysisResult(overrides = {}) {
  return {
    schema_version: 'quant-agent-result.v1',
    status: 'analysis_complete',
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    as_of: new Date(NOW).toISOString(),
    engine: { formula_count: 186, evaluated_count: 134, history_ready_count: 128, warmup_bars: 20 },
    snapshot: {
      signal_state: 'NO_SIGNAL', direction: 'NEUTRAL', composite_alpha_score: -0.12,
      risk_filter_strength: 0.41, blockers: ['DIRECTION_NOT_CONFIRMED', 'RISK_FILTER_REJECTED'],
      trade_plan: null, market_quality: { data_fresh: true, spread_pass: true, liquidity_pass: true },
    },
    safety: { proposal_only: true, paper_only: true, testnet_orders_enabled: false, live_trading: false, withdrawal: false, orders_created: false },
    ...overrides,
  };
}

test('QUANT-01: quant.analyze succeeds on valid BTC M5 candles through the real engine and worker contract', async () => {
  const { createDefaultEngine } = await import('../supabase/functions/nexus-quant-agent/quant/quantEngine.ts');
  const { parseCandles, parseTicker, parseOrderBook } = await loadFuturesFetch();
  const candles = parseCandles(makeCandles(), INTERVAL_MS, NOW);
  assert.equal(candles.length, 250);
  const ticker = parseTicker(validTicker(), 'BTCUSDT');
  const orderBook = parseOrderBook(validDepth());
  const engine = createDefaultEngine();
  const warmupBars = 20;
  const warmupStart = Math.max(0, candles.length - warmupBars - 1);
  for (let index = warmupStart; index < candles.length - 1; index += 1) {
    const bar = candles[index];
    engine.evaluateAll({
      symbol: 'BTCUSDT', timeframe: 'M5', candles: candles.slice(0, index + 1),
      benchmarkCandles: candles.slice(0, index + 1),
      peerCandles: { BTCUSDT: candles.slice(0, index + 1), ETHUSDT: candles.slice(0, index + 1) },
      ticker: null, orderBook: null, now: bar.openTime + INTERVAL_MS,
    });
  }
  const snapshot = engine.evaluateAll({
    symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: candles,
    peerCandles: { BTCUSDT: candles, ETHUSDT: candles }, ticker, orderBook, now: NOW,
  });
  const signal = buildQuantSignal({
    snapshot, candles, ticker, now: NOW, intervalMs: INTERVAL_MS, warmupBars,
    signalThreshold: 0.65, minimumRiskFilter: 0.6, atrMultiplier: 1.8, stopLossPct: 0.015,
  });
  const result = analysisResult({
    snapshot: {
      signal_state: signal.signal_state, direction: signal.direction,
      composite_alpha_score: signal.composite_alpha_score,
      risk_filter_strength: signal.risk_filter_strength,
      trade_plan: signal.trade_plan, blockers: signal.blockers,
      formula_quality: signal.formula_quality, market_quality: signal.market_quality,
    },
  });
  const detail = formatQuantOutput(result, { symbol: 'BTCUSDT', timeframe: 'M5' });
  assert.equal(detail.slice(0, 'quant.analyze:'.length), 'quant.analyze:');
  const payload = JSON.parse(detail.slice('quant.analyze:'.length));
  assert.equal(payload.symbol, 'BTCUSDT');
  assert.equal(payload.timeframe, 'M5');
  assert.equal(payload.safety.orders_created, false);
  assert.equal(payload.safety.live_trading, false);
  assert.equal(payload.safety.withdrawal, false);
  assert.ok(payload.formula_count > 100);
  assert.ok(payload.evaluated_count > 50);
  assert.equal(payload.signal_state, 'NO_SIGNAL');
  assert.equal(payload.trade_plan, null);
  assert.ok(payload.blockers.length > 0, 'weak synthetic market must not emit a signal');
});

test('QUANT-02: empty, incomplete and invalid candle/ticker/depth payloads are rejected explicitly', async () => {
  const { parseCandles, parseTicker, parseOrderBook } = await loadFuturesFetch();
  assert.throws(() => parseCandles([], INTERVAL_MS, NOW), /INSUFFICIENT_CLOSED_CANDLES/);
  assert.throws(() => parseCandles(null, INTERVAL_MS, NOW), /KLINE_SCHEMA_INVALID/);
  assert.throws(() => parseCandles(makeCandles(119), INTERVAL_MS, NOW), /INSUFFICIENT_CLOSED_CANDLES/);
  assert.throws(() => parseCandles(makeCandles(130, { badIndex: 50 }), INTERVAL_MS, NOW), /KLINE_VALUE_INVALID/);
  assert.throws(() => parseCandles(makeCandles(130, { gapIndex: 50 }), INTERVAL_MS, NOW), /KLINE_INTERVAL_GAP/);
  // An unclosed last bar must be dropped, never evaluated as a signal source.
  const withOpenBar = makeCandles(130);
  withOpenBar[withOpenBar.length - 1][6] = NOW + 1000;
  assert.equal(parseCandles(withOpenBar, INTERVAL_MS, NOW).length, 129);
  assert.throws(() => parseTicker({ bidPrice: '10', askPrice: '9' }, 'BTCUSDT'), /BOOK_TICKER_INVALID/);
  assert.throws(() => parseOrderBook({ bids: [], asks: validDepth().asks }), /ORDER_BOOK_INVALID/);
  assert.equal(parseTicker(validTicker(), 'BTCUSDT').symbol, 'BTCUSDT');
});

test('QUANT-03: bounded retry succeeds after transient 429 and fails closed with reason on source failure', async () => {
  const { fetchJson, FUTURES_MAX_RETRIES, FUTURES_ATTEMPT_TIMEOUT_MS, MAX_FUTURES_FETCH_BUDGET_MS } = await loadFuturesFetch();
  assert.ok(MAX_FUTURES_FETCH_BUDGET_MS < 35000, 'downstream retry budget must fit worker timeout');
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
    const port = okServer.address().port;
    const url = `http://127.0.0.1:${port}/fapi/v1/klines`;
    const payload = await fetchJson(url, '/fapi/v1/klines', { sleepImpl, log: () => {} });
    assert.deepEqual(payload, { ok: true });
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [3000], 'Retry-After is capped, never waits 60s');
  } finally {
    await new Promise((resolve) => okServer.close(resolve));
  }

  const failServer = http.createServer((req, res) => {
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'error', code: 'QUANT_BINANCE_UNAVAILABLE' }));
  });
  await new Promise((resolve) => failServer.listen(0, '127.0.0.1', resolve));
  try {
    const port = failServer.address().port;
    const url = `http://127.0.0.1:${port}/fapi/v1/klines`;
    await assert.rejects(
      fetchJson(url, '/fapi/v1/klines', { sleepImpl: async () => {}, log: () => {} }),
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

test('QUANT-04: malformed provider responses and safety downgrades never become successful task output', () => {
  assert.throws(() => formatQuantOutput({ status: 'failed', error: 'PUBLIC_MARKET_DATA_UNAVAILABLE' }), /quant_agent_execution_failed/);
  assert.throws(() => formatQuantOutput(null), /quant_agent_execution_failed/);
  assert.throws(() => formatQuantOutput(analysisResult({ symbol: 'ETHUSDT' }), { symbol: 'BTCUSDT', timeframe: 'M5' }), /quant_agent_result_contract_failed/);
  assert.throws(() => formatQuantOutput(analysisResult({ timeframe: 'H1' }), { symbol: 'BTCUSDT', timeframe: 'M5' }), /quant_agent_result_contract_failed/);
  assert.throws(() => formatQuantOutput(analysisResult({ snapshot: null })), /quant_agent_result_contract_failed/);
  assert.throws(() => formatQuantOutput(analysisResult({ safety: undefined })), /safety_contract/);
  assert.throws(() => formatQuantOutput(analysisResult({ safety: { proposal_only: true, paper_only: true, testnet_orders_enabled: false, live_trading: true, withdrawal: false, orders_created: false } })), /safety_contract/);
  assert.throws(() => formatQuantOutput(analysisResult({ snapshot: { blockers: ['X'.repeat(2200)] } })), /quant_result_too_large/);
  // A well-formed SIGNAL_READY proposal is preserved verbatim; gates are not relaxed.
  const ready = analysisResult({
    snapshot: {
      signal_state: 'SIGNAL_READY', direction: 'LONG', composite_alpha_score: 0.72,
      risk_filter_strength: 0.8, blockers: [],
      trade_plan: { direction: 'LONG', status: 'PROPOSAL_ONLY', stop_loss: 49000, tp1: 51000, tp2: 52000, tp3: 53000 },
      market_quality: { data_fresh: true, spread_pass: true, liquidity_pass: true },
    },
  });
  const payload = JSON.parse(formatQuantOutput(ready, { symbol: 'BTCUSDT', timeframe: 'M5' }).slice('quant.analyze:'.length));
  assert.equal(payload.signal_state, 'SIGNAL_READY');
  assert.equal(payload.trade_plan.status, 'PROPOSAL_ONLY');
  assert.equal(payload.safety.orders_created, false);
});

test('QUANT-05: Quant Gate 0.65/0.60 is unchanged and no signal passes without every gate', () => {
  const candles = [{ openTime: 1_700_000_000_000 }];
  const ticker = { bidPrice: 49999, askPrice: 50001 };
  const base = { snapshot: baseSnapshot(), candles, ticker, now: 1_700_000_070_000, intervalMs: 60_000 };
  const ready = buildQuantSignal(base);
  assert.equal(ready.signal_state, 'SIGNAL_READY');
  assert.equal(ready.trade_plan.status, 'PROPOSAL_ONLY');

  const belowScore = buildQuantSignal({ ...base, snapshot: baseSnapshot({ compositeAlphaScore: 0.6499 }) });
  assert.notEqual(belowScore.signal_state, 'SIGNAL_READY');
  assert.ok(belowScore.blockers.includes('DIRECTION_NOT_CONFIRMED'));
  assert.equal(belowScore.trade_plan, null);

  const belowRisk = buildQuantSignal({ ...base, snapshot: baseSnapshot({ riskFilterStrength: 0.5999 }) });
  assert.notEqual(belowRisk.signal_state, 'SIGNAL_READY');
  assert.ok(belowRisk.blockers.includes('RISK_FILTER_REJECTED'));
  assert.equal(belowRisk.trade_plan, null);

  for (const field of ['spreadPass', 'liquidityPass']) {
    const micro = { spreadPass: true, liquidityPass: true, spreadBps: 1, totalDepthUsd: 500000, [field]: false };
    const rejected = buildQuantSignal({ ...base, snapshot: baseSnapshot({ diagnostics: { atr: 100, microstructure: micro } }) });
    assert.equal(rejected.trade_plan, null);
    assert.ok(rejected.blockers.length > 0);
  }
  const stale = buildQuantSignal({ ...base, now: 1_700_000_500_000 });
  assert.equal(stale.trade_plan, null);
  assert.ok(stale.blockers.includes('MARKET_DATA_STALE'));
  const warmup = buildQuantSignal({ ...base, snapshot: baseSnapshot({ formulas: Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, raw: 0.25, samples: 3 })) }) });
  assert.equal(warmup.signal_state, 'WARMUP_REQUIRED');
  assert.equal(warmup.trade_plan, null);
});

test('QUANT-06: worker propagates upstream reason codes and separates task_type_not_allowed', () => {
  assert.ok(runtimeSource.includes('const QUANT_AGENT_TIMEOUT_MS = 35000;'), 'worker timeout must cover downstream retry budget');
  assert.ok(runtimeSource.includes('signal: AbortSignal.timeout(QUANT_AGENT_TIMEOUT_MS)'));
  assert.ok(runtimeSource.includes('"quant_agent_execution_failed:" + code'), 'upstream reason code must be preserved');
  assert.ok(runtimeSource.includes('"QUANT_AGENT_TIMEOUT"'), 'timeout is reported as a distinct reason');
  assert.ok(runtimeSource.includes('formatQuantOutput(result, { symbol, timeframe })'), 'output contract is bound to task input');
  assert.ok(runtimeSource.includes('throw new Error("task_type_not_allowed")'), 'rollout allowlist error stays separate');
  assert.match(quantAgentSource, /signalThreshold: 0\.65, minimumRiskFilter: 0\.6/);
  assert.doesNotMatch(quantAgentSource, /placeOrder|createOrder|withdraw\(/);
  // Canonical queue contract (retry backoff + dead-letter + idempotent enqueue) is present.
  const lifecycle = fs.readFileSync(path.join(root, 'supabase/nexus-migrations/20261204_0007_nexus_worker_lifecycle_edge_scheduler.sql'), 'utf8');
  assert.match(lifecycle, /when attempt_count<max_attempts and \(deadline_at is null or deadline_at>clock_timestamp\(\)\) then 'queued'/);
  assert.match(lifecycle, /else 'dead_letter' end/);
  const enqueue = fs.readFileSync(path.join(root, 'supabase/nexus-migrations/20261204_0008_nexus_quant_agent_dispatch.sql'), 'utf8');
  assert.match(enqueue, /on conflict\(requested_by,idempotency_key\) do update/);
  assert.match(enqueue, /idempotency key conflicts with another task/);
});

test('QUANT-07: canonical nexus queue retry, dead-letter and duplicate task idempotency (disposable PostgreSQL)', { skip: !process.env.RADAR_TEST_PG_URL }, async () => {
  const { execFileSync } = require('node:child_process');
  const psql = (sql) => execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-q', '-X', process.env.RADAR_TEST_PG_URL], { input: sql, encoding: 'utf8' });
  const out = psql(fs.readFileSync(path.join(root, 'supabase/nexus-migrations/tests/20270102_quant_analyze_retry_idempotency_smoke.sql'), 'utf8'));
  assert.match(out, /QUANT_RETRY_DEAD_LETTER_IDEMPOTENCY_OK/);
});
