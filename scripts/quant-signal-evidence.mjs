#!/usr/bin/env node
/**
 * Reproducible BEFORE/AFTER evidence for the self-benchmark fix.
 *
 * Offline research only. Uses the repository's sha256/provenance-checked public
 * Binance fixtures, the REAL Quant engine, the REAL signal.js gates and the
 * REAL ICT scanner. No credentials, no private account, no order, no deployment.
 *
 *   node scripts/quant-signal-evidence.mjs
 *
 * The fixture's last closed bar is used as the simulated evaluation time so
 * data-freshness is replayed honestly; no threshold is changed.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FIXTURES = path.join(ROOT, 'research/python/fixtures');
const OUT = path.join(ROOT, 'docs/quant/benchmark-signal-evidence.json');
const INTERVAL_MS = 300_000;
const { createDefaultEngine } = await import('../src/quant/quantEngine.ts');
const { selectExternalBenchmark } = await import('../src/quant/benchmark-input.mts');
const { buildQuantSignal } = await import('../supabase/functions/nexus-quant-agent/signal.js');
const { detectIctSetup } = await import('../supabase/functions/nexus-quant-agent/ict.js');

async function load(name) {
  const csv = await readFile(path.join(FIXTURES, `${name}_5m_public.csv`), 'utf8');
  const provenance = JSON.parse(await readFile(path.join(FIXTURES, `${name}_5m_public.provenance.json`), 'utf8'));
  if (createHash('sha256').update(csv).digest('hex') !== provenance.checksum_sha256) throw new Error(`CHECKSUM_MISMATCH:${name}`);
  if (provenance.data_kind !== 'public_api' || provenance.interval !== '5m') throw new Error(`PROVENANCE_INVALID:${name}`);
  const lines = csv.trim().split('\n');
  if (lines.shift() !== 'timestamp,open,high,low,close,volume') throw new Error(`CSV_HEADER:${name}`);
  const candles = lines.map((line) => {
    const [timestamp, open, high, low, close, volume] = line.split(',');
    return { openTime: Date.parse(timestamp), open: Number(open), high: Number(high),
      low: Number(low), close: Number(close), volume: Number(volume) };
  }).filter((c) => Number.isFinite(c.openTime) && c.close > 0);
  if (candles.length !== provenance.rows) throw new Error(`ROW_COUNT_MISMATCH:${name}`);
  return { candles, provenance };
}

const btcData = await load('btcusdt');
const ethData = await load('ethusdt');
const series = { BTCUSDT: btcData.candles, ETHUSDT: ethData.candles };
const CORRELATION_IDS = ['rolling_correlation_risk_filter', 'spearman_rank_correlation_risk_filter',
  'kendall_tau_correlation_risk_filter', 'distance_correlation_risk_filter',
  'mutual_information_risk_filter', 'lead_lag_correlation_risk_filter'];

const results = [];
for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
  const candles = series[symbol];
  const now = candles.at(-1).openTime + INTERVAL_MS;
  const close = candles.at(-1).close;
  const ticker = { symbol, bidPrice: close, bidQty: 2, askPrice: close + 0.01, askQty: 2 };
  const orderBook = { bids: [{ price: close - 0.01, qty: 3 }], asks: [{ price: close + 0.01, qty: 3 }] };
  const ict = detectIctSetup({ candles: candles.map((c) => ({ ...c, closeTime: c.openTime + INTERVAL_MS - 1 })), timeframe: 'M5', now });
  const evaluate = (label, benchmarkCandles, peerCandles) => {
    const engine = createDefaultEngine();
    for (let i = 120; i < candles.length; i += 1) {
      engine.evaluateAll({ symbol, timeframe: 'M5', candles: candles.slice(0, i + 1),
        benchmarkCandles: benchmarkCandles.slice(0, i + 1),
        peerCandles: Object.fromEntries(Object.entries(peerCandles).map(([k, v]) => [k, v.slice(0, i + 1)])),
        ticker, orderBook, now });
    }
    const snapshot = engine.evaluateAll({ symbol, timeframe: 'M5', candles, benchmarkCandles, peerCandles, ticker, orderBook, now });
    const signal = buildQuantSignal({ snapshot, candles, ticker, now, intervalMs: INTERVAL_MS, tickSize: '0.01' });
    const zeroPinned = CORRELATION_IDS.filter((id) => {
      const f = snapshot.formulas.find((item) => item.id === id);
      return f && f.raw !== null && Math.abs(f.raw) < 1e-9;
    });
    return { label, benchmark_symbol: label === 'before_self' ? symbol : selectExternalBenchmark({ symbol, series }).benchmarkSymbol,
      composite_alpha_score: Number(snapshot.compositeAlphaScore.toFixed(6)),
      direction: snapshot.direction, risk_filter_strength: Number(snapshot.riskFilterStrength.toFixed(6)),
      evaluated_count: snapshot.formulas.filter((f) => f.raw !== null).length,
      formula_count: snapshot.formulas.length,
      zero_pinned_correlation_filters: zeroPinned, signal_state: signal.signal_state, blockers: signal.blockers };
  };
  results.push({ symbol, fixture: btcData.provenance.output.replace('btcusdt', symbol.toLowerCase()),
    simulated_now: new Date(now).toISOString(),
    ict: { status: ict.status, score: ict.confluenceScore, bias: ict.bias },
    before_self: evaluate('before_self', candles, { BTCUSDT: btcData.candles, ETHUSDT: ethData.candles }),
    after_external: (() => {
      const selected = selectExternalBenchmark({ symbol, series });
      return evaluate('after_external', selected.benchmarkCandles, selected.peerCandles);
    })(),
  });
}

const evidence = {
  schema_version: 'quant-benchmark-signal-evidence.v1', generated_at: new Date().toISOString(),
  data_kind: 'public_api_ohlcv_fixtures_sha256_verified',
  thresholds: { signal_threshold: 0.65, minimum_risk_filter: 0.6, warmup_bars: 20 },
  limitations: ['OHLCV fixture replay: no historical order book or exchangeInfo; ticker/depth are label-only fixtures',
    'No live signal or order; simulated evaluation time is the fixture last closed bar',
    'Win rate / profit factor / expectancy are undefined: zero real signals on these fixtures'],
  safety: { proposal_only: true, paper_only: true, live_trading: false, withdraw: false, orders_created: false },
  results,
};
await writeFile(OUT, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ evidence: path.relative(ROOT, OUT),
  before: results.map((r) => ({ symbol: r.symbol, composite: r.before_self.composite_alpha_score,
    risk: r.before_self.risk_filter_strength, zeroPinned: r.before_self.zero_pinned_correlation_filters.length })),
  after: results.map((r) => ({ symbol: r.symbol, composite: r.after_external.composite_alpha_score,
    risk: r.after_external.risk_filter_strength, zeroPinned: r.after_external.zero_pinned_correlation_filters.length })),
}, null, 2));
