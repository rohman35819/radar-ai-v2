/**
 * quant-batch1-public-check.mjs — pemeriksaan OFFLINE untuk 33 rumus batch 1.
 *
 * Membaca fixture OHLCV publik (BTCUSDT + ETHUSDT M5) beserta sidecar
 * provenance/checksum, memverifikasi checksum, lalu mengevaluasi engine tanpa
 * jaringan. Tidak ada order, kredensial, worker, atau live trading.
 *
 *   node scripts/quant-batch1-public-check.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const FIXTURES = join(ROOT, 'research', 'python', 'fixtures');
const OUTPUT = join(
  ROOT, 'research', 'python', 'output', 'batch1_public_report.json',
);
const WINDOW = 80;
const STEP = 5;
const RISK_GATE = 0.2;

function loadFixture(name) {
  const csvPath = join(FIXTURES, `${name}_5m_public.csv`);
  const sidecarPath = join(FIXTURES, `${name}_5m_public.provenance.json`);
  const csv = readFileSync(csvPath, 'utf8');
  const provenance = JSON.parse(readFileSync(sidecarPath, 'utf8'));
  const checksum = createHash('sha256').update(csv).digest('hex');
  if (checksum !== provenance.checksum_sha256) throw new Error(`CHECKSUM_MISMATCH:${name}`);
  if (provenance.data_kind !== 'public_api') throw new Error(`DATA_KIND_INVALID:${name}`);
  if (provenance.symbol !== name.toUpperCase() || provenance.interval !== '5m') {
    throw new Error(`PROVENANCE_MISMATCH:${name}`);
  }
  const lines = csv.trim().split('\n');
  if (lines.shift() !== 'timestamp,open,high,low,close,volume') throw new Error(`CSV_HEADER:${name}`);
  const candles = lines.map((line) => {
    const [timestamp, open, high, low, close, volume] = line.split(',');
    return {
      openTime: Date.parse(timestamp),
      open: Number(open), high: Number(high), low: Number(low),
      close: Number(close), volume: Number(volume),
    };
  }).filter((candle) => Number.isFinite(candle.openTime) && candle.close > 0);
  if (candles.length !== provenance.rows) throw new Error(`ROW_COUNT_MISMATCH:${name}`);
  return { candles, provenance };
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * fraction)));
  return sorted[index];
}

const quant = await import('../src/quant/quantEngine.ts');
const btc = loadFixture('btcusdt');
const eth = loadFixture('ethusdt');
const engine = quant.createDefaultEngine();
const now = Date.parse(btc.provenance.end);
const input = {
  symbol: 'BTCUSDT',
  timeframe: 'M5',
  candles: btc.candles,
  benchmarkCandles: eth.candles,
  ticker: null,
  orderBook: null,
  peerCandles: { ETHUSDT: eth.candles },
  now,
};
const snapshot = engine.evaluateAll(input);

// Kalibrasi hanya statistik deskriptif pada jendela historis yang sama; bukan
// bukti edge dan bukan optimasi strategi. Engine risiko dibuat per jendela agar
// history Z-Score tidak membawa informasi antar-jendela.
const allDefinitions = engine.listFormulas();
const adxDefinition = allDefinitions.find((item) => item.id === 'adx_dmi_risk_filter');
if (!adxDefinition) throw new Error('ADX_DEFINITION_MISSING');
const strengths = [];
for (let end = WINDOW; end <= btc.candles.length; end += STEP) {
  const windowInput = {
    ...input,
    candles: btc.candles.slice(end - WINDOW, end),
    benchmarkCandles: eth.candles.slice(end - WINDOW, end),
    peerCandles: { ETHUSDT: eth.candles.slice(end - WINDOW, end) },
  };
  const riskOnly = new quant.QuantFormulaEngine({}, false);
  riskOnly.registerFormula(adxDefinition);
  strengths.push(riskOnly.evaluateAll(windowInput).riskFilterStrength);
}
const sorted = [...strengths].sort((left, right) => left - right);
const batchResults = snapshot.formulas.filter((item) => quant.BATCH1_FORMULA_IDS.includes(item.id));
const batch2Results = snapshot.formulas.filter((item) => quant.BATCH2_FORMULA_IDS.includes(item.id));
const batch3Results = snapshot.formulas.filter((item) => quant.BATCH3_FORMULA_IDS.includes(item.id));
const batch4Results = snapshot.formulas.filter((item) => quant.BATCH4_FORMULA_IDS.includes(item.id));
const batch5Results = snapshot.formulas.filter((item) => quant.BATCH5_FORMULA_IDS.includes(item.id));
const batch6Results = snapshot.formulas.filter((item) => quant.BATCH6_FORMULA_IDS.includes(item.id));
const batch7Results = snapshot.formulas.filter((item) => quant.BATCH7_FORMULA_IDS.includes(item.id));
const batch8Results = snapshot.formulas.filter((item) => quant.BATCH8_FORMULA_IDS.includes(item.id));
const batch9Results = snapshot.formulas.filter((item) => quant.BATCH9_FORMULA_IDS.includes(item.id));
const batch10Results = snapshot.formulas.filter((item) => quant.BATCH10_FORMULA_IDS.includes(item.id));
const batch11Results = snapshot.formulas.filter((item) => quant.BATCH11_FORMULA_IDS.includes(item.id));
const batch12Results = snapshot.formulas.filter((item) => quant.BATCH12_FORMULA_IDS.includes(item.id));
const batch13Results = snapshot.formulas.filter((item) => quant.BATCH13_FORMULA_IDS.includes(item.id));
const batch14Results = snapshot.formulas.filter((item) => quant.BATCH14_FORMULA_IDS.includes(item.id));
const batch15Results = snapshot.formulas.filter((item) => quant.BATCH15_FORMULA_IDS.includes(item.id));
const batch16Results = snapshot.formulas.filter((item) => quant.BATCH16_FORMULA_IDS.includes(item.id));
const batch17Results = snapshot.formulas.filter((item) => quant.BATCH17_FORMULA_IDS.includes(item.id));
const batch18Results = snapshot.formulas.filter((item) => quant.BATCH18_FORMULA_IDS.includes(item.id));
const batch19Results = snapshot.formulas.filter((item) => quant.BATCH19_FORMULA_IDS.includes(item.id));
const batch20Results = snapshot.formulas.filter((item) => quant.BATCH20_FORMULA_IDS.includes(item.id));
const batch21Results = snapshot.formulas.filter((item) => quant.BATCH21_FORMULA_IDS.includes(item.id));
const batch22Results = snapshot.formulas.filter((item) => quant.BATCH22_FORMULA_IDS.includes(item.id));
const batch23Results = snapshot.formulas.filter((item) => quant.BATCH23_FORMULA_IDS.includes(item.id));
const batch24Results = snapshot.formulas.filter((item) => quant.BATCH24_FORMULA_IDS.includes(item.id));
const batch25Results = snapshot.formulas.filter((item) => quant.BATCH25_FORMULA_IDS.includes(item.id));
const batch26Results = snapshot.formulas.filter((item) => quant.BATCH26_FORMULA_IDS.includes(item.id));
const batch27Results = snapshot.formulas.filter((item) => quant.BATCH27_FORMULA_IDS.includes(item.id));
const batch28Results = snapshot.formulas.filter((item) => quant.BATCH28_FORMULA_IDS.includes(item.id));
const batch29Results = snapshot.formulas.filter((item) => quant.BATCH29_FORMULA_IDS.includes(item.id));
const batch30Results = snapshot.formulas.filter((item) => quant.BATCH30_FORMULA_IDS.includes(item.id));
const batch31Results = snapshot.formulas.filter((item) => quant.BATCH31_FORMULA_IDS.includes(item.id));
const batch32Results = snapshot.formulas.filter((item) => quant.BATCH32_FORMULA_IDS.includes(item.id));
const batch33Results = snapshot.formulas.filter((item) => quant.BATCH33_FORMULA_IDS.includes(item.id));
const batch34Results = snapshot.formulas.filter((item) => quant.BATCH34_FORMULA_IDS.includes(item.id));
const batch35Results = snapshot.formulas.filter((item) => quant.BATCH35_FORMULA_IDS.includes(item.id));
const batch36Results = snapshot.formulas.filter((item) => quant.BATCH36_FORMULA_IDS.includes(item.id));
const batch37Results = snapshot.formulas.filter((item) => quant.BATCH37_FORMULA_IDS.includes(item.id));
const batch38Results = snapshot.formulas.filter((item) => quant.BATCH38_FORMULA_IDS.includes(item.id));
const batch39Results = snapshot.formulas.filter((item) => quant.BATCH39_FORMULA_IDS.includes(item.id));
const batch40Results = snapshot.formulas.filter((item) => quant.BATCH40_FORMULA_IDS.includes(item.id));
const batch41Results = snapshot.formulas.filter((item) => quant.BATCH41_FORMULA_IDS.includes(item.id));
const batch42Results = snapshot.formulas.filter((item) => quant.BATCH42_FORMULA_IDS.includes(item.id));
const batch43Results = snapshot.formulas.filter((item) => quant.BATCH43_FORMULA_IDS.includes(item.id));
const batch44Results = snapshot.formulas.filter((item) => quant.BATCH44_FORMULA_IDS.includes(item.id));
const batch45Results = snapshot.formulas.filter((item) => quant.BATCH45_FORMULA_IDS.includes(item.id));
const batch46Results = snapshot.formulas.filter((item) => quant.BATCH46_FORMULA_IDS.includes(item.id));
const batch47Results = snapshot.formulas.filter((item) => quant.BATCH47_FORMULA_IDS.includes(item.id));
const batch48Results = snapshot.formulas.filter((item) => quant.BATCH48_FORMULA_IDS.includes(item.id));
const report = {
  schema_version: 'quant-batch1-public-check.v1',
  checksums_verified: true,
  paper_only: snapshot.paperOnly,
  live_trading: snapshot.liveTrading,
  source: {
    symbol: btc.provenance.symbol,
    interval: btc.provenance.interval,
    start: btc.provenance.start,
    end: btc.provenance.end,
    retrieved_at: btc.provenance.retrieved_at,
    rows: btc.provenance.rows,
    peer_symbol: eth.provenance.symbol,
    peer_rows: eth.provenance.rows,
    checksum_sha256: btc.provenance.checksum_sha256,
    peer_checksum_sha256: eth.provenance.checksum_sha256,
  },
  engine: {
    registered: allDefinitions.length,
    batch1: quant.BATCH1_FORMULA_IDS.length,
    batch2: quant.BATCH2_FORMULA_IDS.length,
    batch3: quant.BATCH3_FORMULA_IDS.length,
    batch4: quant.BATCH4_FORMULA_IDS.length,
    batch5: quant.BATCH5_FORMULA_IDS.length,
    batch6: quant.BATCH6_FORMULA_IDS.length,
    batch7: quant.BATCH7_FORMULA_IDS.length,
    batch8: quant.BATCH8_FORMULA_IDS.length,
    batch9: quant.BATCH9_FORMULA_IDS.length,
    batch10: quant.BATCH10_FORMULA_IDS.length,
    batch11: quant.BATCH11_FORMULA_IDS.length,
    batch12: quant.BATCH12_FORMULA_IDS.length,
    batch13: quant.BATCH13_FORMULA_IDS.length,
    batch14: quant.BATCH14_FORMULA_IDS.length,
    batch15: quant.BATCH15_FORMULA_IDS.length,
    batch16: quant.BATCH16_FORMULA_IDS.length,
    batch17: quant.BATCH17_FORMULA_IDS.length,
    batch18: quant.BATCH18_FORMULA_IDS.length,
    batch19: quant.BATCH19_FORMULA_IDS.length,
    batch20: quant.BATCH20_FORMULA_IDS.length,
    batch21: quant.BATCH21_FORMULA_IDS.length,
    batch22: quant.BATCH22_FORMULA_IDS.length,
    batch23: quant.BATCH23_FORMULA_IDS.length,
    batch24: quant.BATCH24_FORMULA_IDS.length,
    batch25: quant.BATCH25_FORMULA_IDS.length,
    batch26: quant.BATCH26_FORMULA_IDS.length,
    batch27: quant.BATCH27_FORMULA_IDS.length,
    batch28: quant.BATCH28_FORMULA_IDS.length,
    batch29: quant.BATCH29_FORMULA_IDS.length,
    batch30: quant.BATCH30_FORMULA_IDS.length,
    batch31: quant.BATCH31_FORMULA_IDS.length,
    batch32: quant.BATCH32_FORMULA_IDS.length,
    batch33: quant.BATCH33_FORMULA_IDS.length,
    batch34: quant.BATCH34_FORMULA_IDS.length,
    batch35: quant.BATCH35_FORMULA_IDS.length,
    batch36: quant.BATCH36_FORMULA_IDS.length,
    batch37: quant.BATCH37_FORMULA_IDS.length,
    batch38: quant.BATCH38_FORMULA_IDS.length,
    batch39: quant.BATCH39_FORMULA_IDS.length,
    batch40: quant.BATCH40_FORMULA_IDS.length,
    batch41: quant.BATCH41_FORMULA_IDS.length,
    batch42: quant.BATCH42_FORMULA_IDS.length,
    batch43: quant.BATCH43_FORMULA_IDS.length,
    batch44: quant.BATCH44_FORMULA_IDS.length,
    batch45: quant.BATCH45_FORMULA_IDS.length,
    batch46: quant.BATCH46_FORMULA_IDS.length,
    batch47: quant.BATCH47_FORMULA_IDS.length,
    batch48: quant.BATCH48_FORMULA_IDS.length,
    active: snapshot.formulas.filter((item) => item.raw !== null).length,
    active_batch1: batchResults.filter((item) => item.raw !== null).length,
    active_batch2: batch2Results.filter((item) => item.raw !== null).length,
    active_batch3: batch3Results.filter((item) => item.raw !== null).length,
    active_batch4: batch4Results.filter((item) => item.raw !== null).length,
    active_batch5: batch5Results.filter((item) => item.raw !== null).length,
    active_batch6: batch6Results.filter((item) => item.raw !== null).length,
    active_batch7: batch7Results.filter((item) => item.raw !== null).length,
    active_batch8: batch8Results.filter((item) => item.raw !== null).length,
    active_batch9: batch9Results.filter((item) => item.raw !== null).length,
    active_batch10: batch10Results.filter((item) => item.raw !== null).length,
    active_batch11: batch11Results.filter((item) => item.raw !== null).length,
    active_batch12: batch12Results.filter((item) => item.raw !== null).length,
    active_batch13: batch13Results.filter((item) => item.raw !== null).length,
    active_batch14: batch14Results.filter((item) => item.raw !== null).length,
    active_batch15: batch15Results.filter((item) => item.raw !== null).length,
    active_batch16: batch16Results.filter((item) => item.raw !== null).length,
    active_batch17: batch17Results.filter((item) => item.raw !== null).length,
    active_batch18: batch18Results.filter((item) => item.raw !== null).length,
    active_batch19: batch19Results.filter((item) => item.raw !== null).length,
    active_batch20: batch20Results.filter((item) => item.raw !== null).length,
    active_batch21: batch21Results.filter((item) => item.raw !== null).length,
    active_batch22: batch22Results.filter((item) => item.raw !== null).length,
    active_batch23: batch23Results.filter((item) => item.raw !== null).length,
    active_batch24: batch24Results.filter((item) => item.raw !== null).length,
    active_batch25: batch25Results.filter((item) => item.raw !== null).length,
    active_batch26: batch26Results.filter((item) => item.raw !== null).length,
    active_batch27: batch27Results.filter((item) => item.raw !== null).length,
    active_batch28: batch28Results.filter((item) => item.raw !== null).length,
    active_batch29: batch29Results.filter((item) => item.raw !== null).length,
    active_batch30: batch30Results.filter((item) => item.raw !== null).length,
    active_batch31: batch31Results.filter((item) => item.raw !== null).length,
    active_batch32: batch32Results.filter((item) => item.raw !== null).length,
    active_batch33: batch33Results.filter((item) => item.raw !== null).length,
    active_batch34: batch34Results.filter((item) => item.raw !== null).length,
    active_batch35: batch35Results.filter((item) => item.raw !== null).length,
    active_batch36: batch36Results.filter((item) => item.raw !== null).length,
    active_batch37: batch37Results.filter((item) => item.raw !== null).length,
    active_batch38: batch38Results.filter((item) => item.raw !== null).length,
    active_batch39: batch39Results.filter((item) => item.raw !== null).length,
    active_batch40: batch40Results.filter((item) => item.raw !== null).length,
    active_batch41: batch41Results.filter((item) => item.raw !== null).length,
    active_batch42: batch42Results.filter((item) => item.raw !== null).length,
    active_batch43: batch43Results.filter((item) => item.raw !== null).length,
    active_batch44: batch44Results.filter((item) => item.raw !== null).length,
    active_batch45: batch45Results.filter((item) => item.raw !== null).length,
    active_batch46: batch46Results.filter((item) => item.raw !== null).length,
    active_batch47: batch47Results.filter((item) => item.raw !== null).length,
    active_batch48: batch48Results.filter((item) => item.raw !== null).length,
    composite_alpha_score: snapshot.compositeAlphaScore,
    role_scores: snapshot.roleScores,
  },
  batch21_formulas: batch21Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch22_formulas: batch22Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch23_formulas: batch23Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch24_formulas: batch24Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch25_formulas: batch25Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch26_formulas: batch26Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch27_formulas: batch27Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch28_formulas: batch28Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch29_formulas: batch29Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch30_formulas: batch30Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch31_formulas: batch31Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch32_formulas: batch32Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch33_formulas: batch33Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch34_formulas: batch34Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch35_formulas: batch35Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch36_formulas: batch36Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch37_formulas: batch37Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch38_formulas: batch38Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch39_formulas: batch39Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch40_formulas: batch40Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch41_formulas: batch41Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch42_formulas: batch42Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch43_formulas: batch43Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch44_formulas: batch44Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch45_formulas: batch45Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch46_formulas: batch46Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch47_formulas: batch47Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch48_formulas: batch48Results.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })),
  batch20_formulas: batch20Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch19_formulas: batch19Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch18_formulas: batch18Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch17_formulas: batch17Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch16_formulas: batch16Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch15_formulas: batch15Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch14_formulas: batch14Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch13_formulas: batch13Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch12_formulas: batch12Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch11_formulas: batch11Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch10_formulas: batch10Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch9_formulas: batch9Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch8_formulas: batch8Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  batch2_formulas: batch2Results.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
  risk_filter: {
    full_window_strength: snapshot.riskFilterStrength,
    rolling_window_size: WINDOW,
    rolling_step: STEP,
    windows: strengths.length,
    min: sorted[0] ?? null,
    p10: percentile(sorted, 0.1),
    median: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    max: sorted[sorted.length - 1] ?? null,
    below_gate_fraction: strengths.filter((value) => value < RISK_GATE).length / strengths.length,
    gate_threshold: RISK_GATE,
  },
  formulas: batchResults.map((item) => ({
    id: item.id, role: item.role, raw: item.raw, normalized: item.normalized,
  })),
};

writeFileSync(OUTPUT, `${JSON.stringify(report, null, 2, sortKeys())}\n`, 'utf8');
function sortKeys() {
  return (key, value) => (
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value
  );
}
console.log(JSON.stringify({
  report: OUTPUT,
  registered: report.engine.registered,
  active: report.engine.active,
  active_batch1: report.engine.active_batch1,
  risk: report.risk_filter,
}, null, 2));
