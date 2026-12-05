'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const FIXTURES = join(ROOT, 'research', 'python', 'fixtures');
const REPORT_PATH = join(ROOT, 'research', 'python', 'output', 'batch1_public_report.json');

function fixture(name) {
  const csv = readFileSync(join(FIXTURES, `${name}_5m_public.csv`), 'utf8');
  const provenance = JSON.parse(readFileSync(
    join(FIXTURES, `${name}_5m_public.provenance.json`), 'utf8',
  ));
  assert.equal(createHash('sha256').update(csv).digest('hex'), provenance.checksum_sha256);
  assert.equal(provenance.data_kind, 'public_api');
  assert.equal(provenance.interval, '5m');
  assert.equal(provenance.symbol, name.toUpperCase());
  const lines = csv.trim().split('\n');
  assert.equal(lines.shift(), 'timestamp,open,high,low,close,volume');
  const candles = lines.map((line) => {
    const [timestamp, open, high, low, close, volume] = line.split(',');
    return {
      openTime: Date.parse(timestamp),
      open: Number(open), high: Number(high), low: Number(low),
      close: Number(close), volume: Number(volume),
    };
  });
  assert.equal(candles.length, provenance.rows);
  assert.ok(candles.every((item) => Number.isFinite(item.openTime) && item.close > 0));
  return { candles, provenance };
}

async function evaluate() {
  const quant = await import('../src/quant/quantEngine.ts');
  const btc = fixture('btcusdt');
  const eth = fixture('ethusdt');
  const engine = quant.createDefaultEngine();
  const snapshot = engine.evaluateAll({
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles: btc.candles,
    benchmarkCandles: eth.candles,
    ticker: null,
    orderBook: null,
    peerCandles: { ETHUSDT: eth.candles },
    now: Date.parse(btc.provenance.end),
  });
  return { quant, engine, snapshot, btc, eth };
}

test('193 formulas including batches 1–46 evaluate on checksum-verified public M5 candles', async () => {
  const { quant, engine, snapshot, btc, eth } = await evaluate();
  assert.equal(engine.listFormulas().length, 193);
  assert.ok(btc.candles.length >= 100 && eth.candles.length >= 100);
  assert.equal(snapshot.formulas.length, 193);
  assert.ok(snapshot.formulas.filter((item) => item.raw !== null).length >= 116);
  const batch = snapshot.formulas.filter((item) => quant.BATCH1_FORMULA_IDS.includes(item.id));
  const batch2 = snapshot.formulas.filter((item) => quant.BATCH2_FORMULA_IDS.includes(item.id));
  const batch3 = snapshot.formulas.filter((item) => quant.BATCH3_FORMULA_IDS.includes(item.id));
  const batch4 = snapshot.formulas.filter((item) => quant.BATCH4_FORMULA_IDS.includes(item.id));
  const batch5 = snapshot.formulas.filter((item) => quant.BATCH5_FORMULA_IDS.includes(item.id));
  const batch6 = snapshot.formulas.filter((item) => quant.BATCH6_FORMULA_IDS.includes(item.id));
  const batch7 = snapshot.formulas.filter((item) => quant.BATCH7_FORMULA_IDS.includes(item.id));
  const batch8 = snapshot.formulas.filter((item) => quant.BATCH8_FORMULA_IDS.includes(item.id));
  const batch9 = snapshot.formulas.filter((item) => quant.BATCH9_FORMULA_IDS.includes(item.id));
  const batch10 = snapshot.formulas.filter((item) => quant.BATCH10_FORMULA_IDS.includes(item.id));
  const batch11 = snapshot.formulas.filter((item) => quant.BATCH11_FORMULA_IDS.includes(item.id));
  const batch12 = snapshot.formulas.filter((item) => quant.BATCH12_FORMULA_IDS.includes(item.id));
  const batch13 = snapshot.formulas.filter((item) => quant.BATCH13_FORMULA_IDS.includes(item.id));
  const batch14 = snapshot.formulas.filter((item) => quant.BATCH14_FORMULA_IDS.includes(item.id));
  const batch15 = snapshot.formulas.filter((item) => quant.BATCH15_FORMULA_IDS.includes(item.id));
  const batch16 = snapshot.formulas.filter((item) => quant.BATCH16_FORMULA_IDS.includes(item.id));
  const batch17 = snapshot.formulas.filter((item) => quant.BATCH17_FORMULA_IDS.includes(item.id));
  const batch18 = snapshot.formulas.filter((item) => quant.BATCH18_FORMULA_IDS.includes(item.id));
  const batch19 = snapshot.formulas.filter((item) => quant.BATCH19_FORMULA_IDS.includes(item.id));
  const batch20 = snapshot.formulas.filter((item) => quant.BATCH20_FORMULA_IDS.includes(item.id));
  const batch21 = snapshot.formulas.filter((item) => quant.BATCH21_FORMULA_IDS.includes(item.id));
  const batch22 = snapshot.formulas.filter((item) => quant.BATCH22_FORMULA_IDS.includes(item.id));
  const batch23 = snapshot.formulas.filter((item) => quant.BATCH23_FORMULA_IDS.includes(item.id));
  const batch24 = snapshot.formulas.filter((item) => quant.BATCH24_FORMULA_IDS.includes(item.id));
  const batch25 = snapshot.formulas.filter((item) => quant.BATCH25_FORMULA_IDS.includes(item.id));
  const batch26 = snapshot.formulas.filter((item) => quant.BATCH26_FORMULA_IDS.includes(item.id));
  const batch27 = snapshot.formulas.filter((item) => quant.BATCH27_FORMULA_IDS.includes(item.id));
  const batch28 = snapshot.formulas.filter((item) => quant.BATCH28_FORMULA_IDS.includes(item.id));
  const batch29 = snapshot.formulas.filter((item) => quant.BATCH29_FORMULA_IDS.includes(item.id));
  const batch30 = snapshot.formulas.filter((item) => quant.BATCH30_FORMULA_IDS.includes(item.id));
  const batch31 = snapshot.formulas.filter((item) => quant.BATCH31_FORMULA_IDS.includes(item.id));
  const batch32 = snapshot.formulas.filter((item) => quant.BATCH32_FORMULA_IDS.includes(item.id));
  const batch33 = snapshot.formulas.filter((item) => quant.BATCH33_FORMULA_IDS.includes(item.id));
  const batch34 = snapshot.formulas.filter((item) => quant.BATCH34_FORMULA_IDS.includes(item.id));
  const batch35 = snapshot.formulas.filter((item) => quant.BATCH35_FORMULA_IDS.includes(item.id));
  const batch36 = snapshot.formulas.filter((item) => quant.BATCH36_FORMULA_IDS.includes(item.id));
  const batch37 = snapshot.formulas.filter((item) => quant.BATCH37_FORMULA_IDS.includes(item.id));
  const batch38 = snapshot.formulas.filter((item) => quant.BATCH38_FORMULA_IDS.includes(item.id));
  const batch39 = snapshot.formulas.filter((item) => quant.BATCH39_FORMULA_IDS.includes(item.id));
  const batch40 = snapshot.formulas.filter((item) => quant.BATCH40_FORMULA_IDS.includes(item.id));
  const batch41 = snapshot.formulas.filter((item) => quant.BATCH41_FORMULA_IDS.includes(item.id));
  const batch42 = snapshot.formulas.filter((item) => quant.BATCH42_FORMULA_IDS.includes(item.id));
  const batch43 = snapshot.formulas.filter((item) => quant.BATCH43_FORMULA_IDS.includes(item.id));
  const batch44 = snapshot.formulas.filter((item) => quant.BATCH44_FORMULA_IDS.includes(item.id));
  const batch45 = snapshot.formulas.filter((item) => quant.BATCH45_FORMULA_IDS.includes(item.id));
  const batch46 = snapshot.formulas.filter((item) => quant.BATCH46_FORMULA_IDS.includes(item.id));
  assert.equal(batch.length, 33);
  assert.equal(batch2.length, 15);
  assert.equal(batch3.length, 3);
  assert.equal(batch4.length, 3);
  assert.equal(batch5.length, 1);
  assert.equal(batch6.length, 2);
  assert.equal(batch7.length, 2);
  assert.equal(batch8.length, 13);
  assert.equal(batch9.length, 11);
  assert.equal(batch10.length, 5);
  assert.equal(batch11.length, 6);
  assert.equal(batch12.length, 2);
  assert.equal(batch13.length, 3);
  assert.equal(batch14.length, 2);
  assert.equal(batch15.length, 4);
  assert.equal(batch16.length, 4);
  assert.equal(batch17.length, 5);
  assert.equal(batch18.length, 4);
  assert.equal(batch19.length, 6);
  assert.equal(batch20.length, 5);
  assert.equal(batch21.length, 2);
  assert.equal(batch22.length, 3);
  assert.equal(batch23.length, 5);
  assert.equal(batch24.length, 3);
  assert.equal(batch25.length, 2);
  assert.equal(batch26.length, 3);
  assert.equal(batch27.length, 1);
  assert.equal(batch28.length, 1);
  assert.equal(batch29.length, 1);
  assert.equal(batch30.length, 3);
  assert.equal(batch31.length, 1);
  assert.equal(batch32.length, 1);
  assert.equal(batch33.length, 2);
  assert.equal(batch34.length, 2);
  assert.equal(batch35.length, 1);
  assert.equal(batch36.length, 1);
  assert.equal(batch37.length, 1);
  assert.equal(batch38.length, 1);
  assert.equal(batch39.length, 1);
  assert.equal(batch40.length, 1);
  assert.equal(batch41.length, 1);
  assert.equal(batch42.length, 2);
  assert.equal(batch43.length, 1);
  assert.equal(batch44.length, 2);
  assert.equal(batch45.length, 1);
  assert.equal(batch46.length, 1);
  assert.ok(batch46.every((item) => item.role === 'SIGNAL' && (item.raw === null || Number.isFinite(item.raw))));
  assert.ok(batch45.every((item) => item.role === 'RISK_FILTER' && item.raw !== null && Number.isFinite(item.raw) && item.raw >= 0 && item.raw <= 1), 'DCC-GARCH must activate on aligned BTC/ETH public history');
  assert.ok(batch45[0].raw < 0.5, 'high BTC/ETH conditional correlation should reduce risk-approval strength');
  assert.ok(batch42.every((item) => item.role === 'SIZING' && (item.raw === null || Number.isFinite(item.raw))));
  assert.ok(batch43.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))));
  assert.ok(batch44.every((item) => (item.role === 'RISK_FILTER' || item.role === 'SIGNAL') && (item.raw === null || Number.isFinite(item.raw))));
  assert.ok(batch41.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))), 'Sobol QMC requires a valid 24D Joe-Kuo digital net');
  assert.ok(batch40.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))), 'Antithetic Variates requires negative paired payoff covariance for variance reduction');
  assert.ok(batch39.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))), 'Monte Carlo path filter requires sufficient non-flat return history');
  assert.ok(batch38.every((item) => item.role === 'SIGNAL' && (item.raw === null || Number.isFinite(item.raw))), 'CIR requires a stable positive variance-state fit and otherwise fails closed');
  assert.ok(batch37.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))), 'HMM requires separated latent volatility states and otherwise fails closed');
  assert.ok(batch36.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))), 'observed Markov filter must be finite or fail closed when regime transitions are unsupported');
  assert.ok(batch35.every((item) => item.role === 'SIGNAL' && item.raw === null), 'public OHLCV fixture has no aggregate-trade events for Hawkes');
  assert.ok(batch34.some((item) => item.role === 'SIGNAL'));
  assert.ok(batch34.some((item) => item.role === 'RISK_FILTER'));
  assert.ok(batch33.every((item) => item.role === 'RISK_FILTER'), 'Batch33 covariance and tail-dependence outputs are risk filters');
  assert.ok(batch32.every((item) => item.role === 'SIGNAL'), 'Transfer Entropy is a directional signal, not a risk filter or sizing output');
  assert.ok(batch31.every((item) => item.role === 'SIZING' && item.raw === null), 'public fixture has no strategy equity and CPPI parameters are disabled by default');
  assert.ok(batch30.every((item) => item.role === 'RISK_FILTER' && item.raw === null), 'public OHLCV fixture has no aggregate-trade stream');
  assert.ok(batch29.every((item) => item.role === 'RISK_FILTER' && (item.raw === null || Number.isFinite(item.raw))), 'Variance Gamma must fail closed or return a finite bounded score on the public fixture');
  assert.ok(batch28.every((item) => item.role === 'SIZING' && item.raw === null), 'public fixture has no strategy equity and Fixed Ratio Delta is disabled by default');
  assert.ok(batch27.every((item) => item.role === 'RISK_FILTER' && item.raw === null), 'public OHLCV fixture has no strategy equity curve');
  assert.ok(batch26.every((item) => item.role === 'RISK_FILTER' && item.raw === null), 'public OHLCV fixture has no aggregate trades');
  assert.deepEqual(batch25.map((item) => item.role), ['SIGNAL', 'SIZING']);
  assert.ok(batch25.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(batch25.every((item) => item.id !== 'fixed_fractional_sizing' || item.raw === 0.01));
  assert.ok(batch24.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(batch24.every((item) => item.role === (item.id === 'vasicek_model_signal' ? 'SIGNAL' : 'RISK_FILTER')));
  assert.ok(batch23.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(batch23.filter((item) => ['hierarchical_risk_parity_sizing', 'beta_adjusted_exposure_sizing'].includes(item.id))
    .every((item) => item.raw !== null), 'multi-asset sizing activates on aligned BTC/ETH public history');
  assert.ok(batch23.filter((item) => !['hierarchical_risk_parity_sizing', 'beta_adjusted_exposure_sizing'].includes(item.id))
    .every((item) => item.raw === null), 'paper trade and strategy EQ inputs are absent from the OHLCV fixture');
  assert.ok(batch22.every((item) => item.raw === null), 'public OHLCV fixture has no paper trade history');
  assert.ok(batch21.every((item) => item.raw === null), 'public OHLCV fixture has no historical depth snapshots');
  assert.ok(batch20.every((item) => item.raw === null), 'OHLCV-only public fixture has no derivatives snapshot');
  assert.ok(batch19.every((item) => item.raw === null), 'public OHLCV fixture has no aggTrade stream');
  assert.ok(batch18.every((item) => item.raw !== null && Number.isFinite(item.raw)), 'all multi-asset sizing formulas should activate on aligned BTC/ETH public history');
  assert.ok(batch17.every((item) => item.role === 'RISK_FILTER' && item.raw === null), 'EQ risk metrics stay unavailable without strategy equity');
  assert.ok(batch16.every((item) => item.role === 'SIZING' && (item.raw === null || Number.isFinite(item.raw))));
  assert.equal(batch16.find((item) => item.id === 'fractional_kelly_equity_sizing')?.raw, null);
  assert.ok(batch13.some((item) => item.raw !== null), 'pair diagnostics require aligned history and may fail closed individually');
  assert.ok(batch14.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(batch15.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(batch.every((item) => item.raw !== null), 'semua rumus batch 1 aktif pada data publik');
  assert.ok(batch2.every((item) => item.raw !== null), 'semua rumus batch 2 aktif pada data publik');
  assert.ok(batch3.every((item) => item.raw !== null), 'semua rumus batch 3 aktif pada data publik');
  assert.ok(batch4.every((item) => item.raw !== null), 'semua rumus batch 4 aktif pada data publik');
  assert.ok(batch5.every((item) => item.raw !== null), 'GARCH(1,1) aktif pada data publik');
  assert.ok(batch6.every((item) => item.raw !== null), 'EGARCH/GJR-GARCH aktif pada data publik');
  assert.ok(batch7.every((item) => item.raw !== null), 'Spearman/Kendall aktif pada data publik');
  assert.ok(batch8.every((item) => item.raw !== null), 'seluruh faktor OHLCV Batch 8 aktif pada data publik');
  assert.ok(batch9.every((item) => item.raw !== null), 'seluruh faktor tail-risk Batch 9 aktif pada data publik');
  assert.ok(batch10.every((item) => item.raw !== null), 'seluruh faktor dependensi/stasioneritas Batch 10 aktif pada data publik');
  assert.ok(batch11.filter((item) => !['sortino_ratio_signal', 'omega_ratio_signal'].includes(item.id)).every((item) => item.raw !== null), 'market-return research helpers and Chandelier active');
  assert.ok(batch11.filter((item) => ['sortino_ratio_signal', 'omega_ratio_signal'].includes(item.id)).every((item) => item.raw === null), 'EQ-required metrics do not substitute underlying OHLCV returns');
  
  for (const result of snapshot.formulas) {
    assert.ok(Number.isFinite(result.normalized), result.id);
    if (result.role === 'RISK_FILTER') {
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    } else {
      assert.ok(result.normalized >= -1 && result.normalized <= 1, result.id);
    }
  }
  assert.equal(snapshot.paperOnly, true);
  assert.equal(snapshot.liveTrading, false);
  assert.ok(snapshot.riskFilterStrength >= 0 && snapshot.riskFilterStrength <= 1);
});

test('public-data report matches the reproducible offline check', async () => {
  const { quant, snapshot, btc, eth } = await evaluate();
  const batch24 = snapshot.formulas.filter((item) => quant.BATCH24_FORMULA_IDS.includes(item.id));
  const batch25 = snapshot.formulas.filter((item) => quant.BATCH25_FORMULA_IDS.includes(item.id));
  const batch26 = snapshot.formulas.filter((item) => quant.BATCH26_FORMULA_IDS.includes(item.id));
  const batch27 = snapshot.formulas.filter((item) => quant.BATCH27_FORMULA_IDS.includes(item.id));
  const batch28 = snapshot.formulas.filter((item) => quant.BATCH28_FORMULA_IDS.includes(item.id));
  const batch29 = snapshot.formulas.filter((item) => quant.BATCH29_FORMULA_IDS.includes(item.id));
  const batch30 = snapshot.formulas.filter((item) => quant.BATCH30_FORMULA_IDS.includes(item.id));
  const batch31 = snapshot.formulas.filter((item) => quant.BATCH31_FORMULA_IDS.includes(item.id));
  const batch32 = snapshot.formulas.filter((item) => quant.BATCH32_FORMULA_IDS.includes(item.id));
  const batch33 = snapshot.formulas.filter((item) => quant.BATCH33_FORMULA_IDS.includes(item.id));
  const batch34 = snapshot.formulas.filter((item) => quant.BATCH34_FORMULA_IDS.includes(item.id));
  const batch35 = snapshot.formulas.filter((item) => quant.BATCH35_FORMULA_IDS.includes(item.id));
  const batch36 = snapshot.formulas.filter((item) => quant.BATCH36_FORMULA_IDS.includes(item.id));
  const batch37 = snapshot.formulas.filter((item) => quant.BATCH37_FORMULA_IDS.includes(item.id));
  const batch38 = snapshot.formulas.filter((item) => quant.BATCH38_FORMULA_IDS.includes(item.id));
  const batch39 = snapshot.formulas.filter((item) => quant.BATCH39_FORMULA_IDS.includes(item.id));
  const batch40 = snapshot.formulas.filter((item) => quant.BATCH40_FORMULA_IDS.includes(item.id));
  const batch41 = snapshot.formulas.filter((item) => quant.BATCH41_FORMULA_IDS.includes(item.id));
  const batch42 = snapshot.formulas.filter((item) => quant.BATCH42_FORMULA_IDS.includes(item.id));
  const batch43 = snapshot.formulas.filter((item) => quant.BATCH43_FORMULA_IDS.includes(item.id));
  const batch44 = snapshot.formulas.filter((item) => quant.BATCH44_FORMULA_IDS.includes(item.id));
  const batch45 = snapshot.formulas.filter((item) => quant.BATCH45_FORMULA_IDS.includes(item.id));
  const batch46 = snapshot.formulas.filter((item) => quant.BATCH46_FORMULA_IDS.includes(item.id));
  const report = JSON.parse(readFileSync(REPORT_PATH, 'utf8'));
  assert.equal(report.schema_version, 'quant-batch1-public-check.v1');
  assert.equal(report.checksums_verified, true);
  assert.equal(report.paper_only, true);
  assert.equal(report.live_trading, false);
  assert.equal(report.source.checksum_sha256, btc.provenance.checksum_sha256);
  assert.equal(report.source.peer_checksum_sha256, eth.provenance.checksum_sha256);
  assert.equal(report.engine.registered, 193);
  assert.equal(report.engine.batch42, 2);
  assert.equal(report.engine.batch43, 1);
  assert.equal(report.engine.batch44, 2);
  assert.equal(report.engine.batch45, 1);
  assert.equal(report.engine.batch46, 1);
  assert.equal(report.engine.active_batch42, batch42.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch43, batch43.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch44, batch44.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch45, batch45.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch46, batch46.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch42_formulas, batch42.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch43_formulas, batch43.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch44_formulas, batch44.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch45_formulas, batch45.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch46_formulas, batch46.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch24, 3);
  assert.equal(report.engine.active_batch24, batch24.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch24_formulas, batch24.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch25, 2);
  assert.equal(report.engine.active_batch25, batch25.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch25_formulas, batch25.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch26, 3);
  assert.equal(report.engine.active_batch26, batch26.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch26_formulas, batch26.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch27, 1);
  assert.equal(report.engine.active_batch27, batch27.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch27_formulas, batch27.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch28, 1);
  assert.equal(report.engine.active_batch28, batch28.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch28_formulas, batch28.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch29, 1);
  assert.equal(report.engine.active_batch29, batch29.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch29_formulas, batch29.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch30, 3);
  assert.equal(report.engine.active_batch30, batch30.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch30_formulas, batch30.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch31, 1);
  assert.equal(report.engine.batch32, 1);
  assert.equal(report.engine.batch33, 2);
  assert.equal(report.engine.batch34, 2);
  assert.equal(report.engine.batch35, 1);
  assert.equal(report.engine.active_batch35, batch35.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch34, batch34.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch33, batch33.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch32, batch32.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch31, batch31.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch31_formulas, batch31.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch32_formulas, batch32.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch33_formulas, batch33.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch34_formulas, batch34.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.deepEqual(report.batch35_formulas, batch35.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch36, 1);
  assert.equal(report.engine.batch37, 1);
  assert.equal(report.engine.batch38, 1);
  assert.equal(report.engine.active_batch38, batch38.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch38_formulas, batch38.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch39, 1);
  assert.equal(report.engine.active_batch39, batch39.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch39_formulas, batch39.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch40, 1);
  assert.equal(report.engine.active_batch40, batch40.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch40_formulas, batch40.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch41, 1);
  assert.equal(report.engine.active_batch41, batch41.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch41_formulas, batch41.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.active_batch37, batch37.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch37_formulas, batch37.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.active_batch36, batch36.filter((item) => item.raw !== null).length);
  assert.deepEqual(report.batch36_formulas, batch36.map((item) => ({ id: item.id, role: item.role, raw: item.raw, normalized: item.normalized })));
  assert.equal(report.engine.batch1, 33);
  assert.equal(report.engine.batch2, 15);
  assert.equal(report.engine.batch3, 3);
  assert.equal(report.engine.batch4, 3);
  assert.equal(report.engine.batch5, 1);
  assert.equal(report.engine.batch6, 2);
  assert.equal(report.engine.batch7, 2);
  assert.equal(report.engine.batch8, 13);
  assert.equal(report.engine.batch9, 11);
  assert.equal(report.engine.batch10, 5);
  assert.equal(report.engine.batch11, 6);
  assert.equal(report.engine.batch12, 2);
  assert.equal(report.engine.batch13, 3);
  assert.equal(report.engine.batch14, 2);
  assert.equal(report.engine.batch15, 4);
  assert.equal(report.engine.batch16, 4);
  assert.equal(report.engine.batch17, 5);
  assert.equal(report.engine.batch18, 4);
  assert.equal(report.engine.batch19, 6);
  assert.equal(report.engine.batch20, 5);
  assert.equal(report.engine.batch21, 2);
  assert.equal(report.engine.batch22, 3);
  assert.equal(report.engine.batch23, 5);
  assert.equal(report.engine.active_batch23, 2);
  assert.equal(report.engine.active_batch22, 0);
  assert.equal(report.engine.active_batch21, 0);
  assert.equal(report.engine.active_batch18, 4);
  assert.equal(report.engine.active_batch17, 0);
  assert.equal(report.engine.active, snapshot.formulas.filter((item) => item.raw !== null).length);
  assert.equal(report.engine.active_batch1, 33);
  assert.equal(report.engine.active_batch2, 15);
  assert.equal(report.engine.active_batch3, 3);
  assert.equal(report.engine.active_batch4, 3);
  assert.equal(report.engine.active_batch5, 1);
  assert.equal(report.engine.active_batch6, 2);
  assert.equal(report.engine.active_batch7, 2);
  assert.equal(report.engine.active_batch8, 13);
  assert.equal(report.engine.active_batch9, 11);
  assert.equal(report.engine.active_batch10, 5);
  assert.equal(report.engine.active_batch11, 4);
  assert.equal(report.engine.active_batch12, 2);
  assert.deepEqual(report.formulas.map((item) => item.id), [...quant.BATCH1_FORMULA_IDS]);
  assert.ok(report.formulas.every((item) => Number.isFinite(item.normalized)));
  assert.ok(report.risk_filter.windows > 0);
  assert.ok(report.risk_filter.min > report.risk_filter.gate_threshold,
    'ambang 0,2 berada di bawah kekuatan tren minimum yang diamati');
  assert.equal(report.risk_filter.below_gate_fraction, 0);
});
