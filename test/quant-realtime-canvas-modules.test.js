'use strict';

// Batch 22 exact-head release check: registry IDs must be present in the regenerated browser bundle.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

async function loadModules() {
  return Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../src/quant/quantFeeder.ts'),
  ]).then(([engine, feeder]) => ({ engine, feeder }));
}

function makeCandles(count, start, drift) {
  const candles = [];
  let price = start;
  for (let i = 0; i < count; i += 1) {
    price *= 1 + drift + Math.sin(i / 4) * 0.003;
    candles.push({
      openTime: 1_700_000_000_000 + i * 300_000,
      open: price,
      high: price * 1.004,
      low: price * 0.996,
      close: price,
      volume: 1_000 + i,
    });
  }
  return candles;
}

function makeMarket(price) {
  return {
    symbol: 'BTCUSDT',
    ticker: {
      symbol: 'BTCUSDT',
      bidPrice: price * 0.99995,
      bidQty: 1500,
      askPrice: price * 1.00005,
      askQty: 1500,
    },
    orderBook: {
      bids: [{ price: price * 0.99995, qty: 1500 }],
      asks: [{ price: price * 1.00005, qty: 1500 }],
    },
    candlesByTimeframe: { M5: [], M15: [], M30: [], H1: [], H4: [], D1: [] },
    lastPrice: price,
    updatedAt: Date.now(),
  };
}


test('generated browser bundle contains every registered quant formula id', async () => {
  const { engine: quant } = await loadModules();
  const ids = quant.createDefaultEngine().listFormulas().map((formula) => formula.id);
  const bundle = readFileSync('public/quant-live.js', 'utf8');
  const missing = ids.filter((id) => !bundle.includes(id));
  assert.deepEqual(missing, []);
  assert.ok(bundle.length > 100_000, 'expected the generated browser bundle, not the legacy stub');
});

test('quant engine registers 20 core + 33 batch-1 + 15 batch-2 + 3 batch-3 + 3 batch-4 + GARCH and rank-correlation formulas with bounded scores', async () => {
  const { engine: quant } = await loadModules();
  const instance = quant.createDefaultEngine();
  const ids = instance.listFormulas().map((formula) => formula.id);
  assert.equal(ids.length, 193);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of [...quant.BATCH1_FORMULA_IDS, ...quant.BATCH2_FORMULA_IDS, ...quant.BATCH3_FORMULA_IDS, ...quant.BATCH4_FORMULA_IDS, ...quant.BATCH5_FORMULA_IDS, ...quant.BATCH6_FORMULA_IDS, ...quant.BATCH7_FORMULA_IDS, ...quant.BATCH8_FORMULA_IDS, ...quant.BATCH9_FORMULA_IDS, ...quant.BATCH10_FORMULA_IDS, ...quant.BATCH11_FORMULA_IDS, ...quant.BATCH12_FORMULA_IDS, ...quant.BATCH13_FORMULA_IDS, ...quant.BATCH14_FORMULA_IDS, ...quant.BATCH15_FORMULA_IDS, ...quant.BATCH16_FORMULA_IDS, ...quant.BATCH17_FORMULA_IDS, ...quant.BATCH18_FORMULA_IDS, ...quant.BATCH19_FORMULA_IDS, ...quant.BATCH20_FORMULA_IDS, ...quant.BATCH21_FORMULA_IDS, ...quant.BATCH22_FORMULA_IDS, ...quant.BATCH23_FORMULA_IDS, ...quant.BATCH24_FORMULA_IDS, ...quant.BATCH25_FORMULA_IDS, ...quant.BATCH26_FORMULA_IDS, ...quant.BATCH27_FORMULA_IDS, ...quant.BATCH28_FORMULA_IDS, ...quant.BATCH29_FORMULA_IDS, ...quant.BATCH30_FORMULA_IDS, ...quant.BATCH31_FORMULA_IDS, ...quant.BATCH32_FORMULA_IDS, ...quant.BATCH33_FORMULA_IDS, ...quant.BATCH34_FORMULA_IDS, ...quant.BATCH35_FORMULA_IDS, ...quant.BATCH36_FORMULA_IDS, ...quant.BATCH37_FORMULA_IDS, ...quant.BATCH38_FORMULA_IDS, ...quant.BATCH39_FORMULA_IDS, ...quant.BATCH40_FORMULA_IDS, ...quant.BATCH41_FORMULA_IDS, ...quant.BATCH42_FORMULA_IDS, ...quant.BATCH43_FORMULA_IDS, ...quant.BATCH44_FORMULA_IDS, ...quant.BATCH45_FORMULA_IDS, ...quant.BATCH46_FORMULA_IDS]) {
    assert.ok(ids.includes(id), `${id} harus terdaftar pada engine default`);
  }
  for (const required of [
    'log_return', 'return_zscore', 'sample_stddev', 'realised_volatility',
    'rolling_momentum', 'sharpe_ratio', 'mean_reversion_zscore',
    'ornstein_uhlenbeck_kappa', 'pearson_correlation', 'hedge_ratio_beta',
    'pair_spread', 'spread_zscore', 'spread_half_life', 'adf_tstat',
    'gbm_touch_probability', 'pca_market_factor', 'black_scholes_greeks',
    'bid_ask_spread_filter', 'orderbook_liquidity', 'fractional_kelly',
  ]) assert.ok(ids.includes(required), `${required} harus terdaftar`);
  assert.throws(() => instance.registerFormula({ id: 'log_return', name: 'dup', category: 'return_momentum_volatility', weight: 1, evaluate: () => 1 }), /FORMULA_DUPLICATE/);

  const candles = makeCandles(80, 100, 0.0008);
  const snapshot = instance.evaluateAll({
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles,
    benchmarkCandles: makeCandles(80, 100, 0.0005),
    ticker: makeMarket(110).ticker,
    orderBook: makeMarket(110).orderBook,
    peerCandles: { ETHUSDT: makeCandles(80, 60, 0.0004) },
    now: Date.now(),
  });
  assert.ok(Number.isFinite(snapshot.compositeAlphaScore));
  assert.ok(snapshot.compositeAlphaScore >= -1 && snapshot.compositeAlphaScore <= 1);
  for (const result of snapshot.formulas) {
    assert.ok(result.normalized >= -1 && result.normalized <= 1, result.id);
  }
  assert.equal(snapshot.paperOnly, true);
  assert.equal(snapshot.liveTrading, false);
  assert.ok(snapshot.diagnostics.annualisedVolatility >= 0);
  assert.ok(snapshot.diagnostics.greeks.delta >= 0 && snapshot.diagnostics.greeks.delta <= 1);

  const empty = quant.createDefaultEngine().evaluateAll({
    symbol: 'XRPUSDT', timeframe: 'D1', candles: [], benchmarkCandles: [],
    ticker: null, orderBook: null, peerCandles: {}, now: Date.now(),
  });
  assert.ok(Number.isFinite(empty.compositeAlphaScore));
  assert.equal(empty.direction, 'NEUTRAL');

  instance.registerFormula({ id: 'custom_probe', name: 'Probe', category: 'simulation_greeks_risk', weight: 1, evaluate: () => 0.25 });
  const extended = instance.evaluateAll({
    symbol: 'BTCUSDT', timeframe: 'M5', candles, benchmarkCandles: candles,
    ticker: null, orderBook: null, peerCandles: {}, now: Date.now(),
  });
  assert.ok(extended.formulas.some((result) => result.id === 'custom_probe'));
});

test('paper engine stays in SCANNING without signal, opens isolated entry and auto-closes at TP', async () => {
  const { engine: quant, feeder } = await loadModules();
  const engine = quant.createDefaultEngine();
  const candles = makeCandles(80, 100, 0.0008);
  const snapshot = engine.evaluateAll({
    symbol: 'BTCUSDT', timeframe: 'M5', candles,
    benchmarkCandles: makeCandles(80, 100, 0.0005),
    ticker: makeMarket(100).ticker, orderBook: makeMarket(100).orderBook,
    peerCandles: {}, now: Date.now(),
  });
  const executor = new feeder.PaperExecutionEngine();
  const events = [];
  executor.onEvent((event) => events.push(event));

  const quiet = { ...snapshot, compositeAlphaScore: 0.1, direction: 'NEUTRAL' };
  executor.evaluate(quiet, makeMarket(100));
  assert.equal(executor.getState().openPositions.length, 0);
  assert.ok(events.some((event) => event.type === 'SCANNING'));
  assert.ok(!events.some((event) => event.type === 'ENTRY'));

  const confirmed = {
    ...snapshot,
    compositeAlphaScore: 0.9,
    direction: 'LONG',
    diagnostics: { ...snapshot.diagnostics, atr: 0.2, kellyFraction: 0.2 },
  };
  const entryEvents = executor.evaluate(confirmed, makeMarket(100));
  const position = executor.getState().openPositions[0];
  assert.ok(position, 'posisi simulasi harus dibuka');
  assert.equal(position.marginMode, 'ISOLATED');
  assert.ok(position.takeProfitPrice > position.entryPrice);
  assert.ok(position.stopLossPrice < position.entryPrice);
  assert.ok(entryEvents.some((event) => event.type === 'SIGNAL_CONFIRMED'));
  assert.ok(entryEvents.some((event) => event.type === 'ENTRY'));

  const exitEvents = executor.evaluate(confirmed, makeMarket(position.takeProfitPrice + 1));
  const exit = exitEvents.find((event) => event.type === 'EXIT_TP');
  assert.ok(exit, 'TP harus memicu close otomatis');
  assert.equal(exit.message, 'SELL - PROFIT LOCKED');
  assert.equal(executor.getState().openPositions.length, 0);
  const log = executor.getState().log[0];
  assert.equal(log.reason, 'TAKE_PROFIT');
  assert.ok(Number.isFinite(log.pnlUsd));
  assert.ok(log.pnlUsd > 0);
  assert.equal(executor.getState().liveTrading, false);
});

test('paper engine rejects weak liquidity and honours cooldown after stop loss', async () => {
  const { engine: quant, feeder } = await loadModules();
  const snapshot = quant.createDefaultEngine().evaluateAll({
    symbol: 'BTCUSDT', timeframe: 'M5', candles: makeCandles(80, 100, 0.0008),
    benchmarkCandles: makeCandles(80, 100, 0.0005),
    ticker: makeMarket(100).ticker, orderBook: makeMarket(100).orderBook,
    peerCandles: {}, now: Date.now(),
  });
  const strong = {
    ...snapshot, compositeAlphaScore: 0.9, direction: 'LONG',
    diagnostics: { ...snapshot.diagnostics, atr: 0.2, kellyFraction: 0.2 },
  };
  const executor = new feeder.PaperExecutionEngine();
  const thinBook = { ...makeMarket(100), orderBook: { bids: [{ price: 99, qty: 0.01 }], asks: [{ price: 101, qty: 0.01 }] } };
  const rejected = executor.evaluate(strong, thinBook);
  assert.ok(rejected.some((event) => event.type === 'SIGNAL_REJECTED'));
  assert.equal(executor.getState().openPositions.length, 0);

  executor.evaluate(strong, makeMarket(100));
  const position = executor.getState().openPositions[0];
  assert.ok(position);
  const stopped = executor.evaluate(strong, makeMarket(position.stopLossPrice - 1));
  assert.ok(stopped.some((event) => event.type === 'EXIT_SL' && event.message === 'STOP LOSS HIT'));
  const blocked = executor.evaluate(strong, makeMarket(100));
  assert.ok(blocked.some((event) => event.type === 'SIGNAL_REJECTED' && event.message.includes('COOLDOWN')));
});

test('feeder builds direct and same-origin proxy URLs without leaking query parameters', async () => {
  const { feeder } = await loadModules();
  const config = { ...feeder.DEFAULT_FEEDER_CONFIG, baseUrls: [], proxyBase: '/api/quant/binance' };
  const proxyOnly = feeder.buildFetchUrls('/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=120', config);
  assert.equal(proxyOnly.length, 1);
  assert.equal(proxyOnly[0], '/api/quant/binance?symbol=BTCUSDT&interval=5m&limit=120&path=%2Ffapi%2Fv1%2Fklines');

  const both = feeder.buildFetchUrls('/fapi/v1/depth?symbol=ETHUSDT&limit=10', {
    ...config, baseUrls: ['https://fapi.binance.com']
  });
  assert.equal(both.length, 2);
  assert.equal(both[0], 'https://fapi.binance.com/fapi/v1/depth?symbol=ETHUSDT&limit=10');
  assert.ok(both[1].startsWith('/api/quant/binance?'));
  assert.deepEqual(feeder.buildFetchUrls('://broken', config), []);
});

test('stale market data rejects entry even when the alpha score is high', async () => {
  const { engine: quant, feeder } = await loadModules();
  const snapshot = quant.createDefaultEngine().evaluateAll({
    symbol: 'BTCUSDT', timeframe: 'M5', candles: makeCandles(80, 100, 0.0008),
    benchmarkCandles: makeCandles(80, 100, 0.0005),
    ticker: makeMarket(100).ticker, orderBook: makeMarket(100).orderBook,
    peerCandles: {}, now: Date.now(),
  });
  const strong = {
    ...snapshot, compositeAlphaScore: 0.9, direction: 'LONG',
    diagnostics: { ...snapshot.diagnostics, atr: 0.2, kellyFraction: 0.2 },
  };
  const executor = new feeder.PaperExecutionEngine({ maxDataAgeMs: 1_000 });
  const staleMarket = { ...makeMarket(100), updatedAt: Date.now() - 120_000 };
  const events = executor.evaluate(strong, staleMarket);
  assert.ok(events.some((event) => event.type === 'SIGNAL_REJECTED' && event.message.includes('DATA_STALE')));
  assert.equal(executor.getState().openPositions.length, 0);
  assert.ok(!events.some((event) => event.type === 'ENTRY'));
});
