#!/usr/bin/env node
/** Read-only Binance universe inventory. No orders, no private endpoints, no cost. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SPOT = process.env.RADAR_SPOT_EXCHANGE_INFO;
const PROXY = (process.env.RADAR_BINANCE_PROXY_BASE || '').replace(/\/$/, '');
if (!SPOT || !PROXY.startsWith('https://')) throw new Error('RADAR_SPOT_EXCHANGE_INFO and RADAR_BINANCE_PROXY_BASE required');
const curl = (args) => {
  const { execFileSync } = require('node:child_process');
  return JSON.parse(execFileSync('curl', ['-sS', '--fail', '--max-time', '60', ...args], { encoding: 'utf8', maxBuffer: 60 * 1024 * 1024 }));
};
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const spotRaw = JSON.parse(fs.readFileSync(SPOT, 'utf8'));
const spot = spotRaw.symbols.map((s) => ({ symbol: s.symbol, base: s.baseAsset, quoteAsset: s.quoteAsset,
  status: s.status, isSpotTrading: s.isSpotTradingAllowed, isMarginTrading: s.isMarginTradingAllowed }));
const usdm = curl([`${PROXY}?path=/fapi/v1/exchangeInfo&symbol=BTCUSDT`]).symbols.map((s) => ({
  symbol: s.symbol, base: s.baseAsset, quoteAsset: s.quoteAsset, status: s.status,
  contractType: s.contractType, marginAsset: s.marginAsset,
  requiredMarginPercent: s.requiredMarginPercent, maintMarginPercent: s.maintMarginPercent,
  tickSize: (s.filters || []).find((f) => f.filterType === 'PRICE_FILTER')?.tickSize,
  stepSize: (s.filters || []).find((f) => f.filterType === 'LOT_SIZE')?.stepSize,
  minNotional: (s.filters || []).find((f) => f.filterType === 'MIN_NOTIONAL')?.notional,
}));
const eligible = usdm.filter((s) => s.status === 'TRADING' && s.contractType === 'PERPETUAL'
  && s.marginAsset === 'USDT' && s.quoteAsset === 'USDT' && Number(s.requiredMarginPercent) > 0
  && s.tickSize && s.stepSize && s.minNotional);
const excluded = usdm.filter((s) => !eligible.includes(s)).map((s) => ({ symbol: s.symbol,
  reason: [s.status !== 'TRADING' && 'NOT_TRADING', s.contractType !== 'PERPETUAL' && 'NOT_PERPETUAL',
    s.quoteAsset !== 'USDT' && 'NOT_USDT_QUOTE', !(s.tickSize && s.stepSize && s.minNotional) && 'MISSING_FILTERS']
    .filter(Boolean).join(',') || 'UNKNOWN' }));

const evidence = {
  generated_at: new Date().toISOString(),
  sources: { spot: 'https://data-api.binance.vision/api/v3/exchangeInfo (public, read-only)',
    usdm: `${PROXY} (allowlisted read-only public proxy)` },
  spot_sha256: crypto.createHash('sha256').update(fs.readFileSync(SPOT)).digest('hex'),
  counts: { spot_symbols: spot.length, spot_trading: spot.filter((s) => s.status === 'TRADING').length,
    spot_usdt_quote: spot.filter((s) => s.quoteAsset === 'USDT').length,
    usdm_symbols: usdm.length, usdm_perpetual: usdm.filter((s) => s.contractType === 'PERPETUAL').length,
    usdm_eligible_usdt_perpetual: eligible.length, usdm_excluded: excluded.length,
    coinm: 'NOT_INVENTORIED: engine is USD-M only; COIN-M requires dapi and is out of scope' },
  eligible_symbols: eligible.map((s) => s.symbol).sort(),
  excluded,
  eligible_rules: eligible,
};
const out = path.join(ROOT, 'docs/quant/binance-universe-inventory-20261220.json');
fs.writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ counts: evidence.counts, spot_sha256: evidence.spot_sha256 }, null, 2));
