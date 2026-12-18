#!/usr/bin/env node
/** Read-only public Binance USDM universe + margin-rule snapshot. No credentials. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/, '');
if (!BASE.startsWith('https://')) throw new Error('RADAR_BINANCE_PROXY_BASE is required (https)');
const get = (endpoint, params = {}) => {
  const q = new URLSearchParams({ path: endpoint, ...params });
  const text = require('node:child_process').execFileSync('curl',
    ['-sS', '--fail', '--max-time', '30', '-H', 'accept: application/json', `${BASE}?${q}`],
    { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
  return JSON.parse(text);
};
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const raw = get('/fapi/v1/exchangeInfo', { symbol: 'BTCUSDT' });
if (raw.futuresType !== 'U_MARGINED' || !Array.isArray(raw.symbols)) throw new Error('EXCHANGE_INFO_INVALID');
const snapshotText = JSON.stringify(raw);
const snapshotSha = crypto.createHash('sha256').update(snapshotText).digest('hex');
const eligible = raw.symbols.filter((s) => s.status === 'TRADING'
  && s.contractType === 'PERPETUAL' && s.marginAsset === 'USDT' && s.quoteAsset === 'USDT');
const rows = eligible.map((s) => {
  const price = (s.filters || []).find((f) => f.filterType === 'PRICE_FILTER');
  const lot = (s.filters || []).find((f) => f.filterType === 'LOT_SIZE');
  const notional = (s.filters || []).find((f) => f.filterType === 'MIN_NOTIONAL');
  const requiredPct = Number(s.requiredMarginPercent), maintPct = Number(s.maintMarginPercent);
  if (!(requiredPct > 0) || !(maintPct > 0) || !price?.tickSize || !lot?.stepSize) {
    throw new Error(`MARGIN_RULE_INVALID:${s.symbol}`);
  }
  const maxLeverage = Math.floor(1 / (requiredPct / 100) * 1e6) / 1e6;
  if (!Number.isFinite(maxLeverage) || maxLeverage < 1 || maxLeverage > 125) throw new Error(`LEVERAGE_INVALID:${s.symbol}`);
  return { symbol: s.symbol, baseAsset: s.baseAsset, status: s.status, contractType: s.contractType,
    marginAsset: s.marginAsset, quoteAsset: s.quoteAsset,
    requiredMarginPercent: s.requiredMarginPercent, maintMarginPercent: s.maintMarginPercent,
    maxLeverage, liquidationFee: s.liquidationFee, tickSize: price.tickSize, stepSize: lot.stepSize,
    minNotional: notional?.notional ?? null };
});
rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
const evidence = {
  generated_at: new Date().toISOString(),
  source: `${BASE} (read-only proxy forwarding public Binance /fapi/v1/exchangeInfo)`,
  snapshot_sha256: snapshotSha,
  exchange: { timezone: raw.timezone, serverTime: raw.serverTime, futuresType: raw.futuresType },
  counts: { exchange_info_symbols: raw.symbols.length, active: raw.symbols.filter((s) => s.status === 'TRADING').length,
    perpetual: raw.symbols.filter((s) => s.contractType === 'PERPETUAL').length,
    eligible_usdm_usdt_perpetual: rows.length },
  leverage_rule: 'maxLeverage = 1 / (requiredMarginPercent/100); virtual notional cap not raised by leverage',
  symbols: rows,
};
const outDir = path.join(ROOT, 'docs/quant');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'binance-usdm-universe-20261218.json'), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ counts: evidence.counts, snapshot_sha256: snapshotSha,
  leverage_distribution: rows.reduce((a, r) => { a[r.maxLeverage] = (a[r.maxLeverage] || 0) + 1; return a; }, {}) }, null, 2));
