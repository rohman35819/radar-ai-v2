#!/usr/bin/env node
/**
 * Research-only strategy validation on official Binance USD-M historical klines.
 * No production source, threshold, control or live/paper execution is changed.
 * Microstructure is deterministically derived from closed candles and labelled as such.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA_DIR = process.env.RADAR_STRATEGY_DATA_DIR;
if (!DATA_DIR) throw new Error('RADAR_STRATEGY_DATA_DIR is required');
const { createDefaultEngine } = await import(new URL('./src/quant/quantEngine.ts', `file://${ROOT}/`).href);

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
const MONTHS = ['2025-01'];
const INTERVAL = '1h', INTERVAL_MS = 3_600_000, TIMEFRAME = 'H1';
const THRESHOLD = 0.65, MIN_RISK = 0.6, WARMUP = 140, HORIZON = 12;
const NOTIONAL_USD = 1000, FEE_BPS = 4, SLIP_BPS = 1;
const FRACTIONS = [0.3, 0.3, 0.4];

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function loadDataset() {
  const datasets = [], checksums = {};
  for (const symbol of SYMBOLS) {
    const rows = [];
    for (const month of MONTHS) {
      const zip = path.join(DATA_DIR, `${symbol}-1h-${month}.zip`);
      const sumFile = path.join(DATA_DIR, `${symbol}-1h-${month}.zip.CHECKSUM`);
      const expected = fs.readFileSync(sumFile, 'utf8').split(/\s+/)[0];
      const actual = sha256(zip);
      if (expected !== actual) throw new Error(`CHECKSUM_MISMATCH:${symbol}:${month}`);
      checksums[`${symbol}-1h-${month}.zip`] = actual;
      const csv = path.join(DATA_DIR, `${symbol}-1h-${month}.csv`);
      for (const line of fs.readFileSync(csv, 'utf8').trim().split('\n').slice(1)) {
        const p = line.split(',');
        const c = { openTime: Number(p[0]), open: Number(p[1]), high: Number(p[2]), low: Number(p[3]),
          close: Number(p[4]), volume: Number(p[5]), closeTime: Number(p[6]) };
        if ([c.openTime, c.open, c.high, c.low, c.close, c.volume, c.closeTime].every(Number.isFinite)
          && c.openTime > 0 && c.closeTime >= c.openTime + INTERVAL_MS - 1) rows.push(c);
      }
    }
    rows.sort((a, b) => a.openTime - b.openTime);
    const dedup = rows.filter((r, i) => i === 0 || r.openTime !== rows[i - 1].openTime);
    if (dedup.length < WARMUP + HORIZON + 50) throw new Error(`INSUFFICIENT_DATA:${symbol}:${dedup.length}`);
    datasets.push({ symbol, candles: dedup });
  }
  return { datasets, checksums };
}

function tickRounded(value, tick) {
  const decimals = (String(tick).split('.')[1] || '').length;
  return Number((Math.round(value / tick) * tick).toFixed(decimals));
}
function syntheticMarket(candle, symbol) {
  const mid = candle.close;
  return {
    ticker: { symbol, bidPrice: tickRounded(mid * 0.99995, 0.01), bidQty: 2,
      askPrice: tickRounded(mid * 1.00005, 0.01), askQty: 2 },
    orderBook: {
      bids: Array.from({ length: 20 }, (_, i) => ({ price: mid * (1 - 0.0001 * (i + 1)), qty: 2 })),
      asks: Array.from({ length: 20 }, (_, i) => ({ price: mid * (1 + 0.0001 * (i + 1)), qty: 2 })),
    },
  };
}
function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function methodScore(method, snap) {
  const riskGate = 0.5 + 0.5 * snap.riskFilterStrength;
  const dir = (snap.formulas || []).filter((f) => f.role === 'SIGNAL' || f.role === 'RET');
  const directional = dir.map((f) => f.normalized);
  if (method === 'current') return snap.compositeAlphaScore;
  if (method === 'median') return median(directional) * riskGate;
  const cats = Object.values(snap.categoryScores || {});
  if (method === 'category_balanced') return (cats.reduce((a, b) => a + b, 0) / cats.length) * riskGate;
  if (method === 'category_majority') {
    const positive = cats.filter((v) => v > 0.05), negative = cats.filter((v) => v < -0.05);
    if (positive.length >= 2) return (positive.reduce((a, b) => a + b, 0) / positive.length) * riskGate;
    if (negative.length >= 2) return (negative.reduce((a, b) => a + b, 0) / negative.length) * riskGate;
    return 0;
  }
  throw new Error(`UNKNOWN_METHOD:${method}`);
}
function metrics(trades) {
  if (!trades.length) return { samples: 0, win_rate: null, profit_factor: null, expectancy: null, max_drawdown_usd: 0 };
  let equity = 0, peak = 0, maxDD = 0, wins = 0, grossWin = 0, grossLoss = 0;
  for (const t of trades) {
    equity += t.pnl_usd; peak = Math.max(peak, equity); maxDD = Math.max(maxDD, peak - equity);
    if (t.pnl_usd > 0) { wins += 1; grossWin += t.pnl_usd; } else grossLoss += Math.abs(t.pnl_usd);
  }
  return { samples: trades.length, win_rate: Number((wins / trades.length).toFixed(6)),
    profit_factor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(6)) : null,
    expectancy: Number((equity / trades.length).toFixed(6)),
    total_pnl_usd: Number(equity.toFixed(6)), max_drawdown_usd: Number(maxDD.toFixed(6)) };
}
function runBacktest(candles, signals, tick) {
  const trades = [];
  for (let i = WARMUP; i < candles.length - HORIZON; i += 1) {
    const sig = signals[i];
    if (!sig || sig.direction === 'NEUTRAL') continue;
    const entryCandle = candles[i + 1];
    const entryRaw = tickRounded(entryCandle.open, tick);
    const sign = sig.direction === 'LONG' ? 1 : -1;
    const riskDistance = Math.max(sig.atr * 1.8, entryRaw * 0.015);
    const entry = tickRounded(entryRaw + sign * entryRaw * SLIP_BPS / 10_000, tick);
    const sl = tickRounded(entryRaw - sign * riskDistance, tick);
    const levels = [1, 2, 3].map((r) => tickRounded(entryRaw + sign * riskDistance * r, tick));
    let remaining = 1, legs = [];
    for (let j = i + 1; j <= Math.min(i + HORIZON, candles.length - 1); j += 1) {
      const bar = candles[j];
      const hitSL = sign > 0 ? bar.low <= sl : bar.high >= sl;
      if (hitSL && remaining > 0) {
        const exit = tickRounded(sl - sign * sl * SLIP_BPS / 10_000, tick);
        legs.push({ stage: 'SL', fraction: remaining, exit }); remaining = 0; break;
      }
      for (let k = 0; k < 3; k += 1) {
        if (remaining <= 0) break;
        const hit = sign > 0 ? bar.high >= levels[k] : bar.low <= levels[k];
        if (!hit) continue;
        const exit = tickRounded(levels[k] + sign * levels[k] * SLIP_BPS / 10_000, tick);
        legs.push({ stage: `TP${k + 1}`, fraction: FRACTIONS[k], exit });
        remaining = Math.max(0, remaining - FRACTIONS[k]);
      }
      if (remaining <= 0) break;
    }
    if (remaining > 0) {
      const last = candles[Math.min(i + HORIZON, candles.length - 1)];
      const exit = tickRounded(last.close - sign * last.close * SLIP_BPS / 10_000, tick);
      legs.push({ stage: 'HORIZON', fraction: remaining, exit });
    }
    let pnl = 0;
    for (const leg of legs) {
      const legNotional = NOTIONAL_USD * leg.fraction;
      const qty = legNotional / entry;
      pnl += (leg.exit - entry) * qty * sign;
      pnl -= legNotional * (FEE_BPS * 2 + SLIP_BPS * 2) / 10_000;
    }
    trades.push({ symbol: signals[i].symbol, as_of: signals[i].as_of, direction: sig.direction,
      score: sig.score, pnl_usd: Number(pnl.toFixed(6)), legs: legs.map((l) => l.stage) });
  }
  return trades;
}

const { datasets, checksums } = loadDataset();
const methods = ['current', 'median', 'category_balanced', 'category_majority'];
const results = {};
const groupAudit = {};
for (const method of methods) results[method] = { trades: [], gate_stats: { direction_fail: 0, risk_fail: 0, both_fail: 0, pass: 0 }, signals: 0, direction_pass: 0, risk_pass: 0, hypothetical_trades: [] };

for (const { symbol, candles } of datasets) {
  const benchmark = symbol === 'BTCUSDT' ? datasets.find((d) => d.symbol === 'ETHUSDT').candles
    : datasets.find((d) => d.symbol === 'BTCUSDT').candles;
  const benchSymbol = symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT';
  const engine = createDefaultEngine();
  const defs = engine.listFormulas();
  groupAudit[symbol] = { total: defs.length, by_category_role: {}, avg_normalized: {}, conflict: {} };
  for (const d of defs) {
    const key = `${d.category}/${d.role || 'SIGNAL'}`;
    groupAudit[symbol].by_category_role[key] = (groupAudit[symbol].by_category_role[key] || 0) + 1;
  }
  for (let i = WARMUP; i < candles.length; i += 1) {
    const market = syntheticMarket(candles[i - 1], symbol);
    const snap = engine.evaluateAll({ symbol, timeframe: TIMEFRAME, candles: candles.slice(0, i),
      benchmarkCandles: benchmark.slice(0, Math.min(i, benchmark.length)),
      peerCandles: { [benchSymbol]: benchmark.slice(0, Math.min(i, benchmark.length)) },
      ticker: market.ticker, orderBook: market.orderBook, now: candles[i - 1].closeTime });
    for (const f of snap.formulas) {
      const key = `${f.category}/${f.role}`;
      if (!groupAudit[symbol].avg_normalized[key]) groupAudit[symbol].avg_normalized[key] = { sum: 0, n: 0, pos: 0, neg: 0 };
      const g = groupAudit[symbol].avg_normalized[key];
      g.sum += f.normalized; g.n += 1;
      if (f.normalized > 0) g.pos += 1; if (f.normalized < 0) g.neg += 1;
    }
    if (i >= candles.length - HORIZON) continue;
    const atr = snap.diagnostics.atr;
    const common = Number.isFinite(atr) && atr > 0
      && snap.formulas.filter((f) => f.raw !== null).length >= Math.ceil(snap.formulas.length * 0.55);
    for (const method of methods) {
      const score = methodScore(method, snap);
      const dirOk = Math.abs(score) >= THRESHOLD;
      const riskOk = snap.riskFilterStrength >= MIN_RISK;
      if (dirOk) results[method].direction_pass += 1;
      if (riskOk) results[method].risk_pass += 1;
      if (dirOk) results[method].hypothetical_trades.push(...runBacktest(candles, { [i]: { symbol, as_of: new Date(candles[i - 1].closeTime).toISOString(),
        direction: score > 0 ? 'LONG' : 'SHORT', score, atr } }, 0.01));
      if (!common) continue;
      if (dirOk && riskOk) results[method].signals += 1;
      else if (!dirOk && !riskOk) results[method].gate_stats.both_fail += 1;
      else if (!dirOk) results[method].gate_stats.direction_fail += 1;
      else results[method].gate_stats.risk_fail += 1;
      if (dirOk && riskOk) {
        results[method].trades.push(...runBacktest(candles, { [i]: { symbol, as_of: new Date(candles[i - 1].closeTime).toISOString(),
          direction: score > 0 ? 'LONG' : 'SHORT', score, atr } }, 0.01));
      }
    }
  }
  for (const [key, g] of Object.entries(groupAudit[symbol].avg_normalized)) {
    groupAudit[symbol].avg_normalized[key] = { mean: Number((g.sum / g.n).toFixed(6)),
      positive_share: Number((g.pos / g.n).toFixed(6)), negative_share: Number((g.neg / g.n).toFixed(6)) };
  }
}

const comparison = Object.fromEntries(methods.map((m) => [m, {
  signals: results[m].signals, gate_stats: results[m].gate_stats,
  direction_pass: results[m].direction_pass, risk_pass: results[m].risk_pass,
  metrics: metrics(results[m].trades),
  hypothetical_no_risk_gate: metrics(results[m].hypothetical_trades),
}]));
const evidence = {
  generated_at: new Date().toISOString(),
  source: 'official Binance USD-M futures monthly klines, checksum-verified',
  dataset: { symbols: SYMBOLS, months: MONTHS, interval: INTERVAL, timeframe: TIMEFRAME,
    checksums, bar_counts: Object.fromEntries(datasets.map((d) => [d.symbol, d.candles.length])) },
  methodology: { threshold: THRESHOLD, min_risk: MIN_RISK, warmup_bars: WARMUP, horizon_bars: HORIZON,
    notional_usd: NOTIONAL_USD, fee_bps_per_side: FEE_BPS, slippage_bps_per_side: SLIP_BPS,
    microstructure: 'deterministically derived from closed candles (research only)' },
  group_audit: groupAudit,
  methods: {
    current: 'engine compositeAlphaScore (weighted mean of directional normalized) * riskGate',
    median: 'median of directional normalized values * riskGate',
    category_balanced: 'equal-weight mean of three category scores * riskGate',
    category_majority: 'average of categories agreeing in sign (>=2) * riskGate',
  },
  comparison,
  sample_trades: Object.fromEntries(methods.map((m) => [m, results[m].trades.slice(0, 20)])),
};
const out = path.join(ROOT, 'docs/quant/quant-strategy-validation-evidence.json');
fs.writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ bar_counts: evidence.dataset.bar_counts, comparison }, null, 2));
