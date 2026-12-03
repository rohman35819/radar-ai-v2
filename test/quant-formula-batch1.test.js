'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

async function loadEngine() {
  return import('../src/quant/quantEngine.ts');
}

const BATCH_IDS = [
  'sma_signal', 'ema_signal', 'wma_signal', 'dema_signal', 'tema_signal',
  'hma_signal', 'kama_signal', 'vwma_signal', 'macd_signal', 'ppo_signal',
  'adx_dmi_risk_filter', 'aroon_signal', 'parabolic_sar_signal', 'supertrend_signal',
  'ichimoku_signal', 'donchian_breakout_signal', 'keltner_breakout_signal',
  'rsi_wilder_signal', 'stochastic_signal', 'stoch_rsi_signal', 'cci_signal',
  'williams_r_signal', 'roc_signal', 'trix_signal', 'awesome_oscillator_signal',
  'vortex_signal', 'coppock_signal', 'kst_signal', 'linear_regression_slope_signal',
  'kalman_filter_trend_signal', 'tsmom_signal', 'cross_sectional_momentum_signal',
  'heikin_ashi_trend_signal',
];

const BATCH2_IDS = [
  'rolling_zscore_reversion_signal', 'bollinger_bands_signal', 'bollinger_percent_b_signal',
  'connors_rsi_signal', 'percentile_rank_reversion_signal',
  'parkinson_volatility_risk_filter', 'garman_klass_volatility_risk_filter',
  'rogers_satchell_volatility_risk_filter', 'yang_zhang_volatility_risk_filter',
  'ewma_volatility_risk_filter', 'historical_vol_percentile_risk_filter',
  'vol_regime_ratio_risk_filter', 'bollinger_bandwidth_risk_filter',
  'atr_natr_risk_filter', 'chaikin_volatility_risk_filter',
];
const BATCH2_RISK_IDS = BATCH2_IDS.filter((id) => id.endsWith('_risk_filter'));
const BATCH3_IDS = [
  'hurst_rs_risk_filter',
  'lo_mackinlay_variance_ratio_risk_filter',
  'vol_of_vol_risk_filter',
];
const BATCH4_IDS = [
  'dfa_exponent_risk_filter',
  'volatility_cone_risk_filter',
  'rolling_correlation_risk_filter',
];
const BATCH5_IDS = ['garch_11_qmle_risk_filter'];
const BATCH6_IDS = ['egarch_11_risk_filter', 'gjr_garch_11_risk_filter'];
const BATCH7_IDS = ['spearman_rank_correlation_risk_filter', 'kendall_tau_correlation_risk_filter'];
const BATCH8_IDS = [
  'close_to_close_historical_volatility_risk_filter', 'natr_volatility_risk_filter',
  'obv_signal', 'accumulation_distribution_line_signal', 'chaikin_money_flow_signal',
  'chaikin_oscillator_signal', 'money_flow_index_signal', 'force_index_signal',
  'ease_of_movement_signal', 'volume_oscillator_signal', 'amihud_illiquidity_risk_filter',
  'roll_spread_estimator_risk_filter', 'corwin_schultz_spread_risk_filter',
];
const BATCH8_RISK_IDS = BATCH8_IDS.filter((id) => id.endsWith('_risk_filter'));
const BATCH16_IDS = [
  'continuous_kelly_thorp_sizing', 'fractional_kelly_equity_sizing',
  'volatility_targeting_sizing', 'atr_position_sizing',
];
const BATCH20_IDS = [
  'funding_rate_raw_signal', 'funding_rate_zscore_signal',
  'open_interest_delta_signal', 'oi_volume_ratio_signal',
  'long_short_account_ratio_signal',
];
const BATCH21_IDS = ['order_flow_imbalance_signal', 'depth_to_slippage_curve_risk_filter'];
const BATCH22_IDS = ['paper_profit_factor_risk_filter', 'paper_expectancy_risk_filter', 'paper_risk_of_ruin_risk_filter'];
const BATCH23_IDS = [
  'hierarchical_risk_parity_sizing', 'beta_adjusted_exposure_sizing',
  'discrete_kelly_sizing', 'optimal_f_sizing',
  'probabilistic_sharpe_ratio_risk_filter',
];
const BATCH24_IDS = [
  'information_ratio_risk_filter', 'deflated_sharpe_ratio_risk_filter',
  'fixed_fractional_sizing', 'fixed_ratio_sizing', 'cppi_sizing',
  'anchored_vwap_signal', 'twap_execution_fraction_sizing',
  'ledoit_wolf_shrinkage_risk_filter', 'marchenko_pastur_denoising_risk_filter',
  'phillips_perron_risk_filter', 'zivot_andrews_risk_filter',
  'dynamic_time_warping_signal',
];
const BATCH25_IDS = [
  'gbm_process_signal', 'ornstein_uhlenbeck_process_signal',
  'euler_maruyama_signal', 'milstein_scheme_signal',
  'monte_carlo_path_simulation_risk_filter', 'antithetic_variates_risk_filter',
  'quasi_monte_carlo_sobol_risk_filter',
];
const BATCH19_IDS = [
  'cumulative_volume_delta_signal', 'trade_count_imbalance_signal',
  'vpin_risk_filter', 'kyle_lambda_risk_filter',
  'aggtrade_vwap_deviation_signal', 'rolling_volume_profile_poc_signal',
];
const BATCH18_IDS = [
  'inverse_volatility_portfolio_sizing', 'risk_parity_portfolio_sizing',
  'minimum_variance_portfolio_sizing', 'markowitz_mean_variance_sizing',
];
const BATCH17_IDS = [
  'maximum_drawdown_risk_filter', 'average_drawdown_risk_filter',
  'calmar_ratio_risk_filter', 'ulcer_index_risk_filter',
  'equity_sharpe_ratio_risk_filter',
];
const BATCH15_IDS = [
  'order_book_imbalance_signal', 'microprice_deviation_signal',
  'orderbook_spread_risk_filter', 'orderbook_depth_liquidity_risk_filter',
];
const BATCH14_IDS = [
  'kalman_pair_spread_signal',
  'rolling_ols_hedge_stability_risk_filter',
];
const BATCH13_IDS = [
  'engle_granger_cointegration_risk_filter',
  'cointegrated_pair_spread_zscore_signal',
  'ou_pair_half_life_risk_filter',
];
const BATCH12_IDS = [
  'augmented_adf_stationarity_risk_filter',
  'arch_lm_heteroskedasticity_risk_filter',
];
const BATCH11_IDS = [
  'downside_deviation_risk_filter', 'sortino_ratio_signal',
  'omega_ratio_signal', 'gain_to_pain_ratio_signal',
  'upside_potential_ratio_signal', 'chandelier_exit_risk_filter',
];
const BATCH10_IDS = [
  'kpss_level_stationarity_risk_filter', 'distance_correlation_risk_filter',
  'mutual_information_risk_filter', 'granger_causality_risk_filter',
  'lead_lag_correlation_risk_filter',
];
const BATCH9_IDS = [
  'parametric_var_risk_filter', 'historical_var_risk_filter',
  'cornish_fisher_var_risk_filter', 'monte_carlo_var_risk_filter',
  'cvar_expected_shortfall_risk_filter', 'evt_pot_gpd_risk_filter',
  'tail_ratio_risk_filter', 'ljung_box_risk_filter', 'jarque_bera_risk_filter',
  'block_bootstrap_risk_filter', 'filtered_historical_simulation_risk_filter',
];

const RISK_IDS = ['adx_dmi_risk_filter'];
const RET_IDS = ['tsmom_signal', 'cross_sectional_momentum_signal'];

function candles(count, startPrice, drift, wobble = 0.004) {
  let price = startPrice;
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    price *= 1 + drift + Math.sin(i / 3) * wobble;
    rows.push({
      openTime: 1_700_000_000_000 + i * 300_000,
      open: price,
      high: price * (1 + wobble),
      low: price * (1 - wobble),
      close: price,
      volume: 1000 + i,
    });
  }
  return rows;
}

function input(overrides = {}) {
  return {
    symbol: 'BTCUSDT',
    timeframe: 'M5',
    candles: candles(80, 100, 0.0008),
    benchmarkCandles: candles(80, 100, 0.0005),
    ticker: null,
    orderBook: null,
    peerCandles: { ETHUSDT: candles(80, 60, 0.0004) },
    now: Date.now(),
    ...overrides,
  };
}

test('batch 1 registers exactly 33 formulas with the correct roles', async () => {
  const quant = await loadEngine();
  assert.equal(quant.BATCH1_FORMULA_IDS.length, 33);
  assert.deepEqual([...quant.BATCH1_FORMULA_IDS], BATCH_IDS);

  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 33);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 33);
  for (const definition of definitions) {
    assert.ok(BATCH_IDS.includes(definition.id), definition.id);
    assert.ok(definition.weight > 0, definition.id);
    assert.equal(typeof definition.evaluate, 'function', definition.id);
    assert.equal(
      definition.role,
      RISK_IDS.includes(definition.id) ? 'RISK_FILTER'
        : RET_IDS.includes(definition.id) ? 'RET' : 'SIGNAL',
      definition.id,
    );
  }

  const defaults = quant.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(defaults.length, 178);
  for (const id of BATCH2_IDS) assert.ok(defaults.includes(id), `${id} harus aktif di engine default`);
  for (const id of BATCH_IDS) assert.ok(defaults.includes(id), `${id} harus aktif di engine default`);
  assert.equal(new Set(defaults).size, defaults.length);
});

test('batch 2 registers 15 OHLCV/RET formulas with the correct roles', async () => {
  const quant = await loadEngine();
  assert.equal(quant.BATCH2_FORMULA_IDS.length, 15);
  assert.deepEqual([...quant.BATCH2_FORMULA_IDS], BATCH2_IDS);

  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch2Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 15);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 15);
  for (const definition of definitions) {
    assert.ok(BATCH2_IDS.includes(definition.id), definition.id);
    assert.ok(definition.weight > 0, definition.id);
    assert.equal(typeof definition.evaluate, 'function', definition.id);
    assert.equal(definition.role, BATCH2_RISK_IDS.includes(definition.id) ? 'RISK_FILTER' : 'SIGNAL');
  }
});

test('batch 2 formulas return finite bounded values or null for unavailable data', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch2Formulas(engine);
  for (const sample of [
    input({ candles: candles(160, 100, 0.0008) }),
    input({ candles: candles(160, 100, 0).map((candle) => ({ ...candle, high: 100, low: 100 })) }),
    input({ candles: [], benchmarkCandles: [], peerCandles: {} }),
  ]) {
    const snapshot = engine.evaluateAll(sample);
    assert.equal(snapshot.formulas.length, 15);
    assert.ok(Number.isFinite(snapshot.compositeAlphaScore));
    for (const result of snapshot.formulas) {
      assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
      assert.ok(Number.isFinite(result.normalized), result.id);
      if (result.role === 'RISK_FILTER') {
        assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
      } else {
        assert.ok(result.normalized >= -1 && result.normalized <= 1, result.id);
      }
    }
  }
});


test('batch 3 registers three return-based statistical risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH3_FORMULA_IDS], BATCH3_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch3Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 3);
  assert.deepEqual(definitions.map((item) => item.id), BATCH3_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
  assert.ok(definitions.every((item) => item.weight > 0));
  assert.ok(definitions.every((item) => typeof item.evaluate === 'function'));
});

test('batch 3 filters are finite, bounded and fail closed on insufficient or malformed returns', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch3Formulas(engine);
  for (const sample of [
    input({ candles: candles(300, 100, 0.0002) }),
    input({ candles: candles(300, 100, 0).map((candle) => ({ ...candle, high: 100, low: 100 })) }),
    input({ candles: candles(30, 100, 0.001) }),
    input({ candles: candles(300, 100, 0.001).map((candle, index) =>
      index % 13 === 0 ? { ...candle, close: Number.NaN } : candle) }),
    input({ candles: [] }),
  ]) {
    const snapshot = engine.evaluateAll(sample);
    assert.equal(snapshot.formulas.length, 3);
    for (const result of snapshot.formulas) {
      assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
      assert.ok(Number.isFinite(result.normalized), result.id);
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    }
  }
  const short = engine.evaluateAll(input({ candles: candles(30, 100, 0.001) }));
  assert.equal(short.formulas.every((item) => item.raw === null), true);
});


test('batch 4 registers DFA, volatility cone and rolling correlation risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH4_FORMULA_IDS], BATCH4_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch4Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 3);
  assert.deepEqual(definitions.map((item) => item.id), BATCH4_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
  assert.ok(definitions.every((item) => item.weight > 0));
});

test('batch 4 risk filters are finite and bounded with strict sample requirements', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch4Formulas(engine);
  for (const sample of [
    input({ candles: candles(300, 100, 0.0002), benchmarkCandles: candles(300, 100, 0.0001) }),
    input({ candles: candles(30, 100, 0.001), benchmarkCandles: candles(30, 100, 0.0005) }),
    input({ candles: candles(300, 100, 0.001).map((candle, index) =>
      index % 17 === 0 ? { ...candle, close: Number.NaN } : candle) }),
    input({ candles: [], benchmarkCandles: [] }),
  ]) {
    const snapshot = engine.evaluateAll(sample);
    assert.equal(snapshot.formulas.length, 3);
    for (const result of snapshot.formulas) {
      assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
      assert.ok(Number.isFinite(result.normalized), result.id);
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    }
  }
  const short = engine.evaluateAll(input({ candles: candles(30, 100, 0.001), benchmarkCandles: candles(30, 100, 0.001) }));
  assert.equal(short.formulas.every((item) => item.raw === null), true);
});


test('batch 5 registers a deterministic GARCH(1,1) QMLE risk filter', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH5_FORMULA_IDS], BATCH5_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch5Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 1);
  assert.equal(definitions[0].id, BATCH5_IDS[0]);
  assert.equal(definitions[0].role, 'RISK_FILTER');
  assert.ok(definitions[0].weight > 0);
});

test('GARCH(1,1) QMLE is finite, bounded and fails closed without return variance', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch5Formulas(engine);
  for (const sample of [
    input({ candles: candles(300, 100, 0.0002) }),
    input({ candles: candles(50, 100, 0.0002) }),
    input({ candles: candles(300, 100, 0).map((candle) => ({ ...candle, close: 100 })) }),
    input({ candles: [] }),
  ]) {
    const snapshot = engine.evaluateAll(sample);
    assert.equal(snapshot.formulas.length, 1);
    const result = snapshot.formulas[0];
    assert.ok(result.raw === null || Number.isFinite(result.raw));
    assert.ok(Number.isFinite(result.normalized));
    assert.ok(result.normalized >= 0 && result.normalized <= 1);
  }
  const short = engine.evaluateAll(input({ candles: candles(50, 100, 0.001) }));
  assert.equal(short.formulas[0].raw, null);
});


test('batch 6 registers EGARCH and GJR-GARCH as distinct risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH6_FORMULA_IDS], BATCH6_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch6Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 2);
  assert.deepEqual(definitions.map((item) => item.id), BATCH6_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
  assert.ok(definitions.every((item) => item.weight > 0));
});

test('EGARCH and GJR-GARCH are finite, bounded and fail closed on missing variance', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch6Formulas(engine);
  for (const sample of [
    input({ candles: candles(300, 100, 0.0002) }),
    input({ candles: candles(50, 100, 0.0002) }),
    input({ candles: candles(300, 100, 0).map((candle) => ({ ...candle, close: 100 })) }),
    input({ candles: [] }),
  ]) {
    const snapshot = engine.evaluateAll(sample);
    assert.equal(snapshot.formulas.length, 2);
    for (const result of snapshot.formulas) {
      assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
      assert.ok(Number.isFinite(result.normalized), result.id);
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    }
  }
  const short = engine.evaluateAll(input({ candles: candles(50, 100, 0.001) }));
  assert.equal(short.formulas.every((item) => item.raw === null), true);
});


test('batch 7 registers Spearman and Kendall tau-b as rank dependence risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH7_FORMULA_IDS], BATCH7_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch7Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 2);
  assert.deepEqual(definitions.map((item) => item.id), BATCH7_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
});

test('rank dependence filters are bounded and safe for ties, malformed and short samples', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch7Formulas(engine);
  for (const sample of [
    input({ candles: candles(300, 100, 0.0002), benchmarkCandles: candles(300, 100, 0.0001) }),
    input({ candles: candles(300, 100, 0), benchmarkCandles: candles(300, 100, 0) }),
    input({ candles: candles(50, 100, 0.001), benchmarkCandles: candles(50, 100, 0.0005) }),
    input({ candles: [], benchmarkCandles: [] }),
  ]) {
    const snapshot = engine.evaluateAll(sample);
    assert.equal(snapshot.formulas.length, 2);
    for (const result of snapshot.formulas) {
      assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
      assert.ok(Number.isFinite(result.normalized), result.id);
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    }
  }
  const short = engine.evaluateAll(input({ candles: candles(50, 100, 0.001), benchmarkCandles: candles(50, 100, 0.0005) }));
  assert.equal(short.formulas.every((item) => item.raw === null), true);
});


test('batch 8 registers 13 OHLCV volume/liquidity formulas with distinct roles', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH8_FORMULA_IDS], BATCH8_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch8Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 13);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 13);
  for (const definition of definitions) {
    assert.ok(BATCH8_IDS.includes(definition.id), definition.id);
    assert.ok(definition.weight > 0, definition.id);
    assert.equal(typeof definition.evaluate, 'function', definition.id);
    assert.equal(definition.role, BATCH8_RISK_IDS.includes(definition.id) ? 'RISK_FILTER' : 'SIGNAL');
  }
});

test('batch 8 OHLCV estimators are finite, bounded, deterministic and fail closed', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch8Formulas(engine);
  const rising = input({ candles: candles(180, 100, 0.0005) });
  const first = engine.evaluateAll(rising);
  engine.resetHistory();
  const second = engine.evaluateAll(rising);
  assert.deepEqual(first.formulas.map((item) => item.raw), second.formulas.map((item) => item.raw));
  assert.equal(first.formulas.length, 13);
  for (const result of first.formulas) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(Number.isFinite(result.normalized), result.id);
    if (result.role === 'RISK_FILTER') {
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    } else {
      assert.ok(result.normalized >= -1 && result.normalized <= 1, result.id);
    }
  }
  const flat = input({
    candles: candles(180, 100, 0).map((candle) => ({
      ...candle, open: 100, high: 100, low: 100, close: 100, volume: 1000,
    })),
  });
  const flatResults = engine.evaluateAll(flat).formulas;
  for (const result of flatResults) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
  }
  const malformed = input({
    candles: candles(180, 100, 0.0005).map((candle, index) => (
      index % 9 === 0 ? { ...candle, high: Number.POSITIVE_INFINITY } : candle
    )),
  });
  for (const result of engine.evaluateAll(malformed).formulas) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
  }
  const short = engine.evaluateAll(input({ candles: candles(2, 100, 0.001) }));
  assert.equal(short.formulas.length, 13);
  assert.ok(short.formulas.every((item) => item.raw === null));
});


test('batch 8 matches monotone OHLCV reference values', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch8Formulas(engine);
  const monotone = Array.from({ length: 60 }, (_, index) => {
    const close = 100 + index;
    return {
      openTime: 1_700_000_000_000 + index * 300_000,
      open: close - 0.5,
      high: close,
      low: close - 1,
      close,
      volume: 1_000,
    };
  });
  const results = engine.evaluateAll(input({ candles: monotone })).formulas;
  const values = Object.fromEntries(results.map((item) => [item.id, item.raw]));
  assert.equal(values.obv_signal, 1);
  assert.equal(values.accumulation_distribution_line_signal, 1);
  assert.equal(values.chaikin_money_flow_signal, 1);
  assert.equal(values.money_flow_index_signal, 1);
  assert.equal(values.volume_oscillator_signal, 0);
  assert.ok(Number.isFinite(values.force_index_signal));
  assert.ok(values.force_index_signal > 0);
  assert.ok(Number.isFinite(values.close_to_close_historical_volatility_risk_filter));
  assert.ok(values.close_to_close_historical_volatility_risk_filter < 1);
  assert.ok(Number.isFinite(values.natr_volatility_risk_filter));
  assert.ok(values.natr_volatility_risk_filter > 0 && values.natr_volatility_risk_filter < 1);
});


test('batch 9 registers return-distribution and tail-risk diagnostics as risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH9_FORMULA_IDS], BATCH9_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch9Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 11);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 11);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
});

test('batch 9 VaR, tail and bootstrap estimators are bounded and reproducible', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch9Formulas(engine);
  const sample = input({ candles: candles(300, 100, 0.0002) });
  const first = engine.evaluateAll(sample);
  engine.resetHistory();
  const second = engine.evaluateAll(sample);
  assert.equal(first.formulas.length, 11);
  assert.deepEqual(first.formulas.map((item) => item.raw), second.formulas.map((item) => item.raw));
  for (const result of first.formulas) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(Number.isFinite(result.normalized), result.id);
    assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    assert.equal(result.role, 'RISK_FILTER');
  }
  const short = engine.evaluateAll(input({ candles: candles(2, 100, 0.001) }));
  assert.ok(short.formulas.every((item) => item.raw === null));
  const flat = engine.evaluateAll(input({
    candles: candles(300, 100, 0).map((candle) => ({
      ...candle, open: 100, high: 100, low: 100, close: 100,
    })),
  }));
  assert.ok(flat.formulas.every((item) => item.raw === null));
});


test('batch 10 registers KPSS, distance dependence, mutual information, Granger and lead-lag filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH10_FORMULA_IDS], BATCH10_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch10Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 5);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
  assert.equal(new Set(definitions.map((item) => item.id)).size, 5);
});

test('batch 10 dependence and stationarity scores are bounded and deterministic', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch10Formulas(engine);
  const sample = input({
    candles: candles(300, 100, 0.0004),
    benchmarkCandles: candles(300, 90, 0.00015),
  });
  const first = engine.evaluateAll(sample);
  engine.resetHistory();
  const second = engine.evaluateAll(sample);
  assert.equal(first.formulas.length, 5);
  assert.deepEqual(first.formulas.map((item) => item.raw), second.formulas.map((item) => item.raw));
  for (const result of first.formulas) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(Number.isFinite(result.normalized), result.id);
    assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    assert.equal(result.role, 'RISK_FILTER');
  }
  const short = engine.evaluateAll(input({ candles: candles(10, 100, 0.001), benchmarkCandles: candles(10, 90, 0.0005) }));
  assert.ok(short.formulas.every((item) => item.raw === null));
});

test('distance correlation, mutual information and lead-lag detect identical return streams', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch10Formulas(engine);
  const same = candles(160, 100, 0.0003);
  const snapshot = engine.evaluateAll(input({ candles: same, benchmarkCandles: same }));
  const values = Object.fromEntries(snapshot.formulas.map((item) => [item.id, item.raw]));
  assert.ok(values.distance_correlation_risk_filter !== null);
  assert.ok(values.distance_correlation_risk_filter < 1e-8);
  assert.ok(values.mutual_information_risk_filter !== null);
  assert.ok(values.mutual_information_risk_filter < 1e-8);
  assert.ok(values.lead_lag_correlation_risk_filter !== null);
  assert.ok(values.lead_lag_correlation_risk_filter < 1e-8);
});


test('batch 11 registers downside performance and Chandelier exit evaluators', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH11_FORMULA_IDS], BATCH11_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch11Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 6);
  assert.equal(new Set(definitions.map((item) => item.id)).size, 6);
  assert.ok(definitions.every((item) => item.weight > 0));
  assert.equal(definitions.find((item) => item.id === 'downside_deviation_risk_filter')?.role, 'RISK_FILTER');
  assert.equal(definitions.find((item) => item.id === 'chandelier_exit_risk_filter')?.role, 'RISK_FILTER');
  assert.ok(definitions.filter((item) => item.role === 'SIGNAL').length === 4);
});

test('batch 11 risk and performance metrics match symmetric return references', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch11Formulas(engine);
  let price = 100;
  const symmetric = Array.from({ length: 61 }, (_, index) => {
    if (index > 0) price *= Math.exp(index % 2 === 1 ? 0.01 : -0.01);
    return {
      openTime: 1_700_000_000_000 + index * 300_000,
      open: price, high: price * 1.001, low: price * 0.999,
      close: price, volume: 1000,
    };
  });
  const results = engine.evaluateAll(input({
    candles: symmetric,
    equityCurve: symmetric.map((candle) => ({ timestamp: candle.openTime, equity: candle.close })),
  })).formulas;
  const values = Object.fromEntries(results.map((item) => [item.id, item.raw]));
  assert.ok(Number.isFinite(values.downside_deviation_risk_filter));
  assert.ok(values.downside_deviation_risk_filter < 1);
  assert.ok(Math.abs(values.sortino_ratio_signal ?? 99) < 1e-8);
  assert.ok(Math.abs(values.omega_ratio_signal ?? 99) < 1e-8);
  assert.ok(Math.abs(values.gain_to_pain_ratio_signal ?? 99) < 1e-8);
  assert.ok(Number.isFinite(values.upside_potential_ratio_signal));
  assert.ok(Number.isFinite(values.chandelier_exit_risk_filter));

  const marketOnly = engine.evaluateAll(input({ candles: symmetric })).formulas;
  assert.equal(marketOnly.find((item) => item.id === 'sortino_ratio_signal')?.raw, null);
  assert.equal(marketOnly.find((item) => item.id === 'omega_ratio_signal')?.raw, null);
  for (const result of results) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(Number.isFinite(result.normalized), result.id);
    if (result.role === 'RISK_FILTER') {
      assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
    } else {
      assert.ok(result.normalized >= -1 && result.normalized <= 1, result.id);
    }
  }
});


test('batch 12 registers augmented ADF and ARCH-LM statistical risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH12_FORMULA_IDS], BATCH12_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch12Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 2);
  assert.deepEqual(definitions.map((item) => item.id), BATCH12_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
});

test('batch 12 stationarity and heteroskedasticity scores are deterministic and fail closed', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch12Formulas(engine);
  const sample = input({ candles: candles(300, 100, 0.0003) });
  const first = engine.evaluateAll(sample);
  engine.resetHistory();
  const second = engine.evaluateAll(sample);
  assert.deepEqual(first.formulas.map((item) => item.raw), second.formulas.map((item) => item.raw));
  assert.equal(first.formulas.length, 2);
  for (const result of first.formulas) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(Number.isFinite(result.normalized), result.id);
    assert.ok(result.normalized >= 0 && result.normalized <= 1, result.id);
  }
  const short = engine.evaluateAll(input({ candles: candles(20, 100, 0.001) }));
  assert.ok(short.formulas.every((item) => item.raw === null));
  const flat = engine.evaluateAll(input({
    candles: candles(300, 100, 0).map((candle) => ({
      ...candle, open: 100, high: 100, low: 100, close: 100,
    })),
  }));
  assert.ok(flat.formulas.every((item) => item.raw === null));
});


test('batch 13 registers timestamp-aligned Engle-Granger and OU pair diagnostics', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH13_FORMULA_IDS], BATCH13_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch13Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 3);
  assert.deepEqual(definitions.map((item) => item.id), BATCH13_IDS);
  assert.equal(definitions.find((item) => item.id === BATCH13_IDS[0])?.role, 'RISK_FILTER');
  assert.equal(definitions.find((item) => item.id === BATCH13_IDS[1])?.role, 'SIGNAL');
  assert.equal(definitions.find((item) => item.id === BATCH13_IDS[2])?.role, 'RISK_FILTER');
});

test('batch 13 finds stationary synthetic pair residuals and rejects unaligned candles', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch13Formulas(engine);
  const benchmark = candles(300, 100, 0.0004, 0.003);
  const asset = benchmark.map((candle, index) => {
    const close = 120 * Math.pow(candle.close / 100, 1.15) * Math.exp(Math.sin(index / 7) * 0.002);
    return {
      ...candle, open: close, high: close * 1.004, low: close * 0.996, close,
    };
  });
  const results = engine.evaluateAll(input({ candles: asset, benchmarkCandles: benchmark })).formulas;
  assert.equal(results.length, 3);
  assert.ok(results.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(Number.isFinite(results.find((item) => item.id === BATCH13_IDS[0])?.raw));
  assert.ok(Number.isFinite(results.find((item) => item.id === BATCH13_IDS[1])?.raw));
  assert.ok(Number.isFinite(results.find((item) => item.id === BATCH13_IDS[2])?.raw));
  const unaligned = engine.evaluateAll(input({
    candles: asset.map((candle) => ({ ...candle, openTime: candle.openTime + 60_000 })),
    benchmarkCandles: benchmark,
  }));
  assert.ok(unaligned.formulas.every((item) => item.raw === null));
});


test('batch 14 registers Kalman pair signal and rolling OLS hedge stability', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH14_FORMULA_IDS], BATCH14_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch14Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 2);
  assert.equal(definitions.find((item) => item.id === BATCH14_IDS[0])?.role, 'SIGNAL');
  assert.equal(definitions.find((item) => item.id === BATCH14_IDS[1])?.role, 'RISK_FILTER');
});

test('batch 14 pair estimators handle timestamped samples and reject unaligned inputs', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch14Formulas(engine);
  const benchmark = candles(300, 100, 0.0004, 0.003);
  const asset = benchmark.map((candle, index) => {
    const close = 120 * Math.pow(candle.close / 100, 1.15) * Math.exp(Math.sin(index / 7) * 0.002);
    return { ...candle, open: close, high: close * 1.004, low: close * 0.996, close };
  });
  const results = engine.evaluateAll(input({ candles: asset, benchmarkCandles: benchmark })).formulas;
  assert.equal(results.length, 2);
  assert.ok(results.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(Number.isFinite(results.find((item) => item.id === BATCH14_IDS[0])?.raw));
  assert.ok(Number.isFinite(results.find((item) => item.id === BATCH14_IDS[1])?.raw));
  const unaligned = engine.evaluateAll(input({
    candles: asset.map((candle) => ({ ...candle, openTime: candle.openTime + 60_000 })),
    benchmarkCandles: benchmark,
  }));
  assert.ok(unaligned.formulas.every((item) => item.raw === null));
});


test('batch 15 registers order-book imbalance, microprice, spread and depth factors', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH15_FORMULA_IDS], BATCH15_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch15Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 4);
  assert.equal(definitions.find((item) => item.id === BATCH15_IDS[0])?.role, 'SIGNAL');
  assert.equal(definitions.find((item) => item.id === BATCH15_IDS[1])?.role, 'SIGNAL');
  assert.ok(definitions.filter((item) => item.role === 'RISK_FILTER').length === 2);
});

test('batch 15 order-book metrics use real snapshot depth and fail closed when absent', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch15Formulas(engine);
  const orderBook = {
    bids: Array.from({ length: 12 }, (_, i) => ({ price: 100 - i * 0.01, qty: 5 + i })),
    asks: Array.from({ length: 12 }, (_, i) => ({ price: 100.1 + i * 0.01, qty: 3 + i })),
  };
  const sample = input({ orderBook });
  const results = engine.evaluateAll(sample).formulas;
  assert.equal(results.length, 4);
  const values = Object.fromEntries(results.map((item) => [item.id, item.raw]));
  assert.ok(values.order_book_imbalance_signal > 0);
  assert.ok(values.microprice_deviation_signal > 0);
  assert.ok(values.orderbook_spread_risk_filter > 0 && values.orderbook_spread_risk_filter <= 1);
  assert.ok(values.orderbook_depth_liquidity_risk_filter > 0 && values.orderbook_depth_liquidity_risk_filter <= 1);
  const missing = engine.evaluateAll(input({ orderBook: null }));
  assert.ok(missing.formulas.every((item) => item.raw === null));
  const malformed = engine.evaluateAll(input({
    orderBook: { bids: [{ price: -1, qty: 1 }], asks: [{ price: 101, qty: 1 }] },
  }));
  assert.ok(malformed.formulas.every((item) => item.raw === null));
});


test('SIZING role remains isolated from alpha direction and risk gating', async () => {
  const quant = await loadEngine();
  const withSizing = new quant.QuantFormulaEngine({}, false);
  const withoutSizing = new quant.QuantFormulaEngine({}, false);
  const alphaPlugins = [
    { id: 'alpha-a', name: 'Alpha A', category: 'return_momentum_volatility', role: 'SIGNAL', weight: 1, evaluate: () => 0.25 },
    { id: 'alpha-b', name: 'Alpha B', category: 'mean_reversion_statarb', role: 'SIGNAL', weight: 1, evaluate: () => -0.1 },
    { id: 'risk-a', name: 'Risk A', category: 'simulation_greeks_risk', role: 'RISK_FILTER', weight: 1, evaluate: () => 0.8 },
  ];
  for (const plugin of alphaPlugins) {
    withSizing.registerFormula(plugin);
    withoutSizing.registerFormula(plugin);
  }
  withSizing.registerFormula({
    id: 'fractional-sizing', name: 'Fractional Sizing', category: 'simulation_greeks_risk',
    role: 'SIZING', weight: 100, evaluate: () => 0.35,
  });
  const sample = input({ candles: candles(80, 100, 0.0002) });
  const sizingSnapshot = withSizing.evaluateAll(sample);
  const alphaSnapshot = withoutSizing.evaluateAll(sample);
  assert.equal(sizingSnapshot.sizingScore, 0.35);
  assert.equal(sizingSnapshot.roleScores.SIZING, 0.35);
  assert.equal(alphaSnapshot.sizingScore, 0);
  assert.equal(sizingSnapshot.compositeAlphaScore, alphaSnapshot.compositeAlphaScore);
  assert.equal(sizingSnapshot.direction, alphaSnapshot.direction);
});


test('batch 16 registers four explicit SIZING outputs', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH16_FORMULA_IDS], BATCH16_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch16Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 4);
  assert.ok(definitions.every((item) => item.role === 'SIZING'));
});

test('batch 16 sizing outputs are bounded and strategy-EQ Kelly fails closed without equity', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch16Formulas(engine);
  const market = candles(300, 100, 0.0003);
  const withoutEquity = engine.evaluateAll(input({ candles: market })).formulas;
  assert.equal(withoutEquity.find((item) => item.id === 'fractional_kelly_equity_sizing')?.raw, null);
  const withEquity = engine.evaluateAll(input({
    candles: market,
    equityCurve: market.map((candle) => ({
      timestamp: candle.openTime,
      equity: 10_000 * (candle.close / market[0].close),
    })),
  }));
  assert.equal(withEquity.formulas.length, 4);
  assert.ok(withEquity.sizingScore > 0 && withEquity.sizingScore <= 1);
  for (const result of withEquity.formulas) {
    assert.equal(result.role, 'SIZING');
    assert.ok(result.raw === null || (Number.isFinite(result.raw) && result.raw >= 0 && result.raw <= 1));
    assert.ok(result.normalized >= 0 && result.normalized <= 1);
  }
});


test('batch 17 registers five strategy-equity risk filters', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH17_FORMULA_IDS], BATCH17_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch17Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 5);
  assert.deepEqual(definitions.map((item) => item.id), BATCH17_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
});

test('batch 17 uses strategy EQ only and matches drawdown reference values', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch17Formulas(engine);
  const withoutEquity = engine.evaluateAll(input()).formulas;
  assert.ok(withoutEquity.every((item) => item.raw === null), 'OHLCV cannot substitute strategy EQ');

  const start = 1_700_000_000_000;
  const equityCurve = [
    { timestamp: start, equity: 100 },
    { timestamp: start + 86_400_000, equity: 120 },
    ...Array.from({ length: 29 }, (_, index) => ({
      timestamp: start + (index + 2) * 86_400_000,
      equity: 90,
    })),
  ];
  const snapshot = engine.evaluateAll(input({ equityCurve }));
  assert.equal(snapshot.formulas.length, 5);
  const values = Object.fromEntries(snapshot.formulas.map((item) => [item.id, item.raw]));
  assert.ok(Math.abs(values.maximum_drawdown_risk_filter - 0.75) < 1e-12);
  assert.ok(Math.abs(values.average_drawdown_risk_filter - 0.75) < 1e-12);
  assert.ok(Math.abs(values.ulcer_index_risk_filter - (1 / (1 + 2.5 * Math.sqrt(29 / 31)))) < 1e-12);
  assert.ok(values.calmar_ratio_risk_filter < 0.5);
  assert.ok(values.equity_sharpe_ratio_risk_filter < 0.5);
  assert.ok(snapshot.riskFilterStrength >= 0 && snapshot.riskFilterStrength <= 1);

  const invalid = engine.evaluateAll(input({
    equityCurve: equityCurve.map((point, index) => index === 2
      ? { ...point, timestamp: equityCurve[1].timestamp, equity: 0 }
      : point),
  }));
  assert.ok(invalid.formulas.every((item) => item.raw === null));
});


test('batch 18 registers inverse-volatility, risk parity, minimum variance and Markowitz sizing', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH18_FORMULA_IDS], BATCH18_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch18Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 4);
  assert.ok(definitions.every((item) => item.role === 'SIZING'));
});

test('batch 18 uses timestamp-aligned multi-asset returns and returns bounded weights', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch18Formulas(engine);
  const asset = candles(300, 100, 0.0002, 0.002);
  const lowVol = candles(300, 80, 0.0001, 0.0008);
  const highVol = candles(300, 40, 0.0003, 0.004);
  const peers = { ETHUSDT: lowVol, SOLUSDT: highVol };
  const sample = input({ candles: asset, peerCandles: peers });
  const first = engine.evaluateAll(sample);
  engine.resetHistory();
  const second = engine.evaluateAll(sample);
  assert.equal(first.formulas.length, 4);
  assert.deepEqual(first.formulas.map((item) => item.raw), second.formulas.map((item) => item.raw));
  assert.ok(first.sizingScore >= 0 && first.sizingScore <= 1);
  for (const result of first.formulas) {
    assert.equal(result.role, 'SIZING');
    assert.ok(result.raw === null || (Number.isFinite(result.raw) && result.raw >= 0 && result.raw <= 1));
  }
  const noPeers = engine.evaluateAll(input({ candles: asset, peerCandles: {} }));
  assert.ok(noPeers.formulas.every((item) => item.raw === null));
  const unaligned = engine.evaluateAll(input({
    candles: asset,
    peerCandles: {
      ETHUSDT: lowVol.map((candle) => ({ ...candle, openTime: candle.openTime + 60_000 })),
      SOLUSDT: highVol.map((candle) => ({ ...candle, openTime: candle.openTime + 60_000 })),
    },
  }));
  assert.ok(unaligned.formulas.every((item) => item.raw === null));
  const gapPeer = lowVol.filter((_, index) => index !== 250);
  const gap = engine.evaluateAll(input({ candles: asset, peerCandles: { ETHUSDT: gapPeer, SOLUSDT: highVol } }));
  assert.ok(gap.formulas.every((item) => item.raw === null), 'missing bar must not be compressed into a false one-bar return');

  const lowVolCurrent = candles(300, 100, 0.0002, 0.0002);
  const currentAfterAlphabeticalPeers = engine.evaluateAll(input({
    symbol: 'XRPUSDT',
    candles: lowVolCurrent,
    peerCandles: {
      ETHUSDT: candles(300, 80, 0.0001, 0.006),
      SOLUSDT: candles(300, 40, 0.0003, 0.012),
    },
  }));
  const currentWeight = currentAfterAlphabeticalPeers.formulas.find(
    (item) => item.id === 'inverse_volatility_portfolio_sizing',
  );
  assert.ok(currentWeight?.raw !== null && currentWeight?.raw > 0.5,
    'the returned portfolio weight must correspond to the current symbol, not sorted peer order');
});


test('batch 19 registers CVD, trade imbalance, VPIN, Kyle lambda, VWAP and volume-profile POC', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH19_FORMULA_IDS], BATCH19_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch19Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 6);
  assert.equal(definitions.filter((item) => item.role === 'SIGNAL').length, 4);
  assert.equal(definitions.filter((item) => item.role === 'RISK_FILTER').length, 2);
});

test('batch 19 aggregate-trade factors use taker side, sorted time and finite volume', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch19Formulas(engine);
  const tradeNow = Date.now();
  const trades = Array.from({ length: 240 }, (_, index) => ({
    id: index + 1,
    timestamp: tradeNow - 239_000 + index * 1000,
    price: 100 + Math.sin(index / 8) * 0.2 + index * 0.0002,
    quantity: 0.5 + (index % 7) * 0.1,
    isBuyerMaker: index % 3 === 0,
  }));
  const sample = input({ trades, now: tradeNow });
  const results = engine.evaluateAll(sample).formulas;
  assert.equal(results.length, 6);
  const values = Object.fromEntries(results.map((item) => [item.id, item.raw]));
  assert.ok(Number.isFinite(values.cumulative_volume_delta_signal));
  assert.ok(Number.isFinite(values.trade_count_imbalance_signal));
  assert.ok(Number.isFinite(values.vpin_risk_filter));
  assert.ok(Number.isFinite(values.kyle_lambda_risk_filter));
  assert.ok(Number.isFinite(values.aggtrade_vwap_deviation_signal));
  assert.ok(Number.isFinite(values.rolling_volume_profile_poc_signal));
  for (const result of results) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(Number.isFinite(result.normalized), result.id);
    if (result.role === 'RISK_FILTER') assert.ok(result.normalized >= 0 && result.normalized <= 1);
    else assert.ok(result.normalized >= -1 && result.normalized <= 1);
  }
  const missing = engine.evaluateAll(input({ trades: [], now: tradeNow }));
  assert.ok(missing.formulas.every((item) => item.raw === null));
  const unsorted = engine.evaluateAll(input({ trades: [...trades].reverse(), now: tradeNow }));
  assert.ok(unsorted.formulas.every((item) => item.raw === null));
  const stale = trades.map((trade, index) => ({ ...trade, timestamp: tradeNow - 600_000 + index * 1000 }));
  assert.ok(engine.evaluateAll(input({ trades: stale, now: tradeNow })).formulas.every((item) => item.raw === null));
  const future = trades.map((trade, index) => ({ ...trade, timestamp: tradeNow + 10_000 + index * 1000 }));
  assert.ok(engine.evaluateAll(input({ trades: future, now: tradeNow })).formulas.every((item) => item.raw === null));
});


test('batch 20 registers funding, OI and long-short derivatives signals', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH20_FORMULA_IDS], BATCH20_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch20Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 5);
  assert.ok(definitions.every((item) => item.role === 'SIGNAL'));
});

test('batch 20 uses fresh derivative snapshots and fails closed when unavailable', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch20Formulas(engine);
  const market = candles(300, 100, 0.001, 0);
  const base = input({ candles: market });
  const derivatives = {
    fundingRates: Array.from({ length: 30 }, (_, i) => ({
      timestamp: base.now - (29 - i) * 8 * 60 * 60_000,
      rate: i === 29 ? 0.0008 : 0.0001 + Math.sin(i) * 0.00001,
    })),
    openInterest: [
      { timestamp: base.now - 60_000, value: 1000 },
      { timestamp: base.now, value: 1100 },
    ],
    longShortRatios: [{ timestamp: base.now, ratio: 1.4 }],
    updatedAt: base.now,
  };
  const results = engine.evaluateAll({ ...base, derivatives }).formulas;
  assert.equal(results.length, 5);
  const values = Object.fromEntries(results.map((item) => [item.id, item.raw]));
  assert.ok(values.funding_rate_raw_signal < 0);
  assert.ok(values.funding_rate_zscore_signal < 0);
  assert.ok(values.open_interest_delta_signal > 0);
  assert.ok(Number.isFinite(values.oi_volume_ratio_signal));
  assert.ok(values.long_short_account_ratio_signal < 0);
  const missing = engine.evaluateAll({ ...base, derivatives: undefined });
  assert.ok(missing.formulas.every((item) => item.raw === null));
  const stale = engine.evaluateAll({
    ...base, derivatives: { ...derivatives, updatedAt: base.now - 10 * 60_000 },
  });
  assert.ok(stale.formulas.every((item) => item.raw === null));
});


test('batch 21 registers OFI and depth-to-slippage with separate roles', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH21_FORMULA_IDS], BATCH21_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch21Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 2);
  assert.deepEqual(definitions.map((item) => item.id), BATCH21_IDS);
  assert.equal(definitions[0].role, 'SIGNAL');
  assert.equal(definitions[1].role, 'RISK_FILTER');
});

test('batch 21 calculates best-quote OFI and slippage only from fresh contiguous depth history', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch21Formulas(engine);
  const now = Date.now();
  const orderBookHistory = Array.from({ length: 30 }, (_, index) => ({
    timestamp: now - (29 - index) * 20_000,
    orderBook: {
      bids: [{ price: 100, qty: 100 + index * 0.2 }, { price: 99.5, qty: 100 }],
      asks: [{ price: 101, qty: 100 - index * 0.1 }, { price: 101.5, qty: 100 }],
    },
  }));
  const snapshot = engine.evaluateAll(input({ orderBookHistory, now }));
  assert.equal(snapshot.formulas.length, 2);
  assert.equal(snapshot.formulas[0].role, 'SIGNAL');
  assert.equal(snapshot.formulas[1].role, 'RISK_FILTER');
  assert.ok(snapshot.formulas[0].raw > 0, 'rising bid and falling ask size should create positive OFI');
  assert.ok(snapshot.formulas[1].raw !== null && Number.isFinite(snapshot.formulas[1].raw));
  assert.ok(snapshot.formulas[1].raw >= 0 && snapshot.formulas[1].raw <= 1);

  const missing = engine.evaluateAll(input({ orderBookHistory: [], now }));
  assert.ok(missing.formulas.every((item) => item.raw === null));
  const stale = engine.evaluateAll(input({
    orderBookHistory: orderBookHistory.map((point) => ({ ...point, timestamp: point.timestamp - 180_000 })),
    now,
  }));
  assert.ok(stale.formulas.every((item) => item.raw === null));
  const gap = engine.evaluateAll(input({
    orderBookHistory: orderBookHistory.map((point, index) => index === 15
      ? { ...point, timestamp: point.timestamp + 90_000 }
      : point),
    now,
  }));
  assert.ok(gap.formulas.every((item) => item.raw === null));
});


test('batch 22 registers paper Profit Factor, Expectancy and Risk-of-Ruin diagnostics', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH22_FORMULA_IDS], BATCH22_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch22Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 3);
  assert.deepEqual(definitions.map((item) => item.id), BATCH22_IDS);
  assert.ok(definitions.every((item) => item.role === 'RISK_FILTER'));
});

test('batch 22 uses only recent closed paper trades and a real strategy equity baseline', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch22Formulas(engine);
  const now = Date.now();
  const paperTradeHistory = Array.from({ length: 40 }, (_, index) => ({
    pnlUsd: index % 4 === 0 ? -10 : 20,
    pnlPctOnMargin: index % 4 === 0 ? -2 : 4,
    marginUsd: 100,
    openedAt: now - (40 - index) * 3_600_000 - 60_000,
    closedAt: now - (40 - index) * 3_600_000,
  }));
  const equityCurve = [
    { timestamp: now - 40 * 3_600_000, equity: 10_000 },
    { timestamp: now, equity: 10_500 },
  ];
  const sample = input({ paperTradeHistory, equityCurve, now });
  const snapshot = engine.evaluateAll(sample);
  assert.equal(snapshot.formulas.length, 3);
  const values = Object.fromEntries(snapshot.formulas.map((item) => [item.id, item.raw]));
  assert.ok(values.paper_profit_factor_risk_filter > 0.8);
  assert.ok(values.paper_expectancy_risk_filter > 0.5);
  assert.ok(values.paper_risk_of_ruin_risk_filter >= 0 && values.paper_risk_of_ruin_risk_filter <= 1);
  assert.equal(values.paper_risk_of_ruin_risk_filter,
    engine.evaluateAll(sample).formulas[2].raw, 'bootstrap must be deterministic');
  for (const result of snapshot.formulas) {
    assert.ok(result.raw !== null && Number.isFinite(result.raw), result.id);
    assert.ok(result.raw >= 0 && result.raw <= 1, result.id);
  }
  const missing = engine.evaluateAll(input({ paperTradeHistory: [], equityCurve, now }));
  assert.ok(missing.formulas.every((item) => item.raw === null));
  const noEquity = engine.evaluateAll(input({ paperTradeHistory, now }));
  assert.equal(noEquity.formulas.find((item) => item.id === 'paper_risk_of_ruin_risk_filter').raw, null);
  const stale = paperTradeHistory.map((trade) => ({ ...trade, closedAt: now - 100 * 24 * 60 * 60_000 }));
  assert.ok(engine.evaluateAll(input({ paperTradeHistory: stale, equityCurve, now })).formulas.every((item) => item.raw === null));
});

test('batch 23 registers HRP, beta exposure, Kelly, optimal-f and PSR with isolated roles', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH23_FORMULA_IDS], BATCH23_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch23Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 5);
  assert.deepEqual(definitions.map((item) => item.id), BATCH23_IDS);
  assert.deepEqual(definitions.map((item) => item.role), [
    'SIZING', 'SIZING', 'SIZING', 'SIZING', 'RISK_FILTER',
  ]);
});

test('batch 23 HRP matches the two-asset inverse-variance reference', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch23Formulas(engine);
  const own = candles(120, 100, 0, 0.001);
  const peer = candles(120, 60, 0, 0.003);
  const snapshot = engine.evaluateAll(input({
    candles: own, benchmarkCandles: peer, peerCandles: { ETHUSDT: peer },
  }));
  const hrp = snapshot.formulas.find((item) => item.id === 'hierarchical_risk_parity_sizing');
  assert.ok(hrp && hrp.raw !== null && hrp.role === 'SIZING');
  const variance = (rows) => {
    const returns = rows.slice(1).map((row, index) => (
      Math.log(row.close / (rows[index]?.close ?? row.close))
    ));
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
    return returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  };
  const ownVariance = variance(own), peerVariance = variance(peer);
  const expected = peerVariance / (ownVariance + peerVariance);
  assert.ok(Math.abs(hrp.raw - expected) < 1e-9, `HRP ${hrp.raw} vs ${expected}`);

  const missing = engine.evaluateAll(input({ candles: own, peerCandles: {}, benchmarkCandles: peer }));
  assert.equal(missing.formulas.find((item) => item.id === 'hierarchical_risk_parity_sizing').raw, null);
});

test('batch 23 beta exposure falls with beta and sizing never leaks into alpha', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(engine);
  quant.registerBatch23Formulas(engine);
  const read = (wobble) => {
    const sample = input({
      candles: candles(120, 100, 0.0004, wobble),
      benchmarkCandles: candles(120, 100, 0.0004, 0.004),
      peerCandles: { ETHUSDT: candles(120, 60, 0.0002, 0.002) },
    });
    const snapshot = engine.evaluateAll(sample);
    const result = snapshot.formulas.find((item) => item.id === 'beta_adjusted_exposure_sizing');
    assert.ok(result && result.raw !== null);
    assert.ok(result.raw >= 0 && result.raw <= 1);
    assert.ok(result.raw <= engine.getConfig().kellyCap);
    return { result, snapshot };
  };
  const high = read(0.02).result.raw;
  const low = read(0.002).result.raw;
  assert.ok(low >= high, 'beta lebih tinggi harus menurunkan exposure');
  assert.equal(engine.evaluateAll(input({ benchmarkCandles: [] }))
    .formulas.find((item) => item.id === 'beta_adjusted_exposure_sizing').raw, null);

  const sample = input({
    candles: candles(120, 100, 0.0004, 0.01),
    benchmarkCandles: candles(120, 100, 0.0004, 0.004),
    peerCandles: { ETHUSDT: candles(120, 60, 0.0002, 0.002) },
  });
  const baseline = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(baseline);
  const withBatch23Engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(withBatch23Engine);
  quant.registerBatch23Formulas(withBatch23Engine);
  const withBatch23 = withBatch23Engine.evaluateAll(sample);
  const withoutBatch23 = baseline.evaluateAll(sample);
  assert.equal(withBatch23.compositeAlphaScore, withoutBatch23.compositeAlphaScore);
  assert.equal(withBatch23.riskFilterStrength, withoutBatch23.riskFilterStrength);
  assert.equal(withBatch23.direction, withoutBatch23.direction);
});

test('batch 23 Kelly and optimal-f use paper trades with documented cap', async () => {
  const quant = await loadEngine();
  const now = Date.now();
  const paperTradeHistory = Array.from({ length: 40 }, (_, index) => {
    const win = index % 5 < 3;
    return {
      pnlUsd: win ? 10 : -10,
      pnlPctOnMargin: win ? 1 : -1,
      marginUsd: 1000,
      openedAt: now - (40 - index) * 3_600_000 - 60_000,
      closedAt: now - (40 - index) * 3_600_000,
    };
  });
  const read = (kellyCap) => {
    const engine = new quant.QuantFormulaEngine({ kellyCap }, false);
    quant.registerBatch23Formulas(engine);
    const snapshot = engine.evaluateAll(input({ paperTradeHistory, now }));
    return Object.fromEntries(snapshot.formulas.map((item) => [item.id, item.raw]));
  };
  const full = read(0.25);
  assert.ok(Math.abs(full.discrete_kelly_sizing - 0.2) < 1e-12);
  assert.ok(Math.abs(full.optimal_f_sizing - 0.2) < 1e-12);
  const capped = read(0.1);
  assert.ok(Math.abs(capped.discrete_kelly_sizing - 0.1) < 1e-12);
  assert.ok(Math.abs(capped.optimal_f_sizing - 0.1) < 1e-12);
  assert.equal(read(0.25).probabilistic_sharpe_ratio_risk_filter, null);

  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch23Formulas(engine);
  assert.ok(engine.evaluateAll(input({ now })).formulas
    .filter((item) => item.id === 'discrete_kelly_sizing' || item.id === 'optimal_f_sizing')
    .every((item) => item.raw === null));
});

test('batch 23 probabilistic Sharpe is 0.5 at zero mean and fails closed on bad EQ', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch23Formulas(engine);
  const now = Date.now();
  const read = (equityCurve) => engine.evaluateAll(input({ equityCurve, now }))
    .formulas.find((item) => item.id === 'probabilistic_sharpe_ratio_risk_filter').raw;
  const flat = Array.from({ length: 81 }, (_, index) => ({
    timestamp: now - (80 - index) * 86_400_000,
    equity: index % 2 === 0 ? 100 : 101,
  }));
  assert.ok(Math.abs(read(flat) - 0.5) < 1e-6);
  const growing = Array.from({ length: 81 }, (_, index) => ({
    timestamp: now - (80 - index) * 86_400_000,
    equity: 100 * Math.pow(1.003, index) * (index % 2 === 0 ? 0.999 : 1),
  }));
  assert.ok(read(growing) > 0.5);
  assert.equal(read(flat.slice(0, 40)), null);
  assert.equal(read(flat.map((point, index) => (index === 20 ? { ...point, equity: 0 } : point))), null);
  assert.equal(read(flat.map((point, index) => (index === 20 ? { ...point, timestamp: flat[19].timestamp } : point))), null);
});

test('every batch-1 formula survives missing, malformed and zero-denominator data', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(engine);

  for (const inputCase of [
    input({ candles: [], benchmarkCandles: [], peerCandles: {} }),
    input({ candles: candles(5, 100, 0.001), benchmarkCandles: [], peerCandles: {} }),
    input({
      candles: candles(80, 100, 0.001).map((candle, index) => (
        index % 11 === 0 ? { ...candle, close: Number.NaN, high: Number.POSITIVE_INFINITY } : candle
      )),
      peerCandles: { ETHUSDT: [{ ...candles(1, 60, 0)[0], close: Number.NaN }] },
    }),
    input({
      candles: candles(80, 100, 0).map((candle) => ({ ...candle, high: 100, low: 100 })),
      benchmarkCandles: candles(80, 100, 0),
      peerCandles: {},
    }),
  ]) {
    const snapshot = engine.evaluateAll(inputCase);
    assert.equal(snapshot.formulas.length, 33);
    assert.ok(Number.isFinite(snapshot.compositeAlphaScore));
    assert.ok(snapshot.compositeAlphaScore >= -1 && snapshot.compositeAlphaScore <= 1);
    assert.ok(snapshot.riskFilterStrength >= 0 && snapshot.riskFilterStrength <= 1);
    for (const result of snapshot.formulas) {
      assert.ok(result.raw === null || Number.isFinite(result.raw), `${result.id} raw`);
      assert.ok(Number.isFinite(result.normalized), `${result.id} normalized`);
      if (result.role === 'RISK_FILTER') {
        assert.ok(result.normalized >= 0 && result.normalized <= 1, `${result.id} risk scale`);
      } else {
        assert.ok(result.normalized >= -1 && result.normalized <= 1, `${result.id} bounded`);
      }
    }
  }
  assert.equal(snapshotPaperOnly(engine, input()), true);
});

function snapshotPaperOnly(engine, sample) {
  const snapshot = engine.evaluateAll(sample);
  return snapshot.paperOnly === true && snapshot.liveTrading === false;
}

test('ADX/DMI works as a strength filter, not a direction trigger', async () => {
  const quant = await loadEngine();
  const { PaperExecutionEngine } = await import('../src/quant/quantFeeder.ts');
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(engine);

  const snapshot = engine.evaluateAll(input());
  const adx = snapshot.formulas.find((result) => result.id === 'adx_dmi_risk_filter');
  assert.ok(adx, 'ADX/DMI harus terdaftar');
  assert.equal(adx.role, 'RISK_FILTER');
  assert.ok(adx.normalized >= 0 && adx.normalized <= 1);
  assert.ok(snapshot.roleScores.RISK_FILTER >= 0 && snapshot.roleScores.RISK_FILTER <= 1);

  const market = {
    symbol: 'BTCUSDT',
    ticker: { symbol: 'BTCUSDT', bidPrice: 99.99, bidQty: 2000, askPrice: 100.01, askQty: 2000 },
    orderBook: {
      bids: [{ price: 99.99, qty: 2000 }],
      asks: [{ price: 100.01, qty: 2000 }],
    },
    lastPrice: 100,
    updatedAt: Date.now(),
    candlesByTimeframe: {},
  };
  const strong = {
    ...snapshot,
    compositeAlphaScore: 0.9,
    direction: 'LONG',
    riskFilterStrength: 1,
    diagnostics: { ...snapshot.diagnostics, atr: 0.2, kellyFraction: 0.2 },
  };
  const strongExecutor = new PaperExecutionEngine();
  const strongEvents = strongExecutor.evaluate(strong, market);
  assert.ok(strongEvents.some((event) => event.type === 'ENTRY'));
  assert.ok(!strongEvents.some((event) => event.message.includes('TREND_FILTER_LEMAH')));

  const weak = { ...strong, riskFilterStrength: 0 };
  const weakExecutor = new PaperExecutionEngine();
  const weakEvents = weakExecutor.evaluate(weak, market);
  assert.ok(weakEvents.some((event) => event.type === 'SIGNAL_REJECTED' &&
    event.message.includes('TREND_FILTER_LEMAH')));
  assert.equal(weakExecutor.getState().openPositions.length, 0);
});

test('cross-sectional momentum compares peers and falls back safely', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch1Formulas(engine);
  const own = candles(80, 100, 0.001);

  const read = (peers) => {
    const snapshot = engine.evaluateAll(input({ candles: own, peerCandles: peers }));
    const result = snapshot.formulas.find((item) => item.id === 'cross_sectional_momentum_signal');
    assert.ok(result && result.raw !== null);
    assert.ok(Number.isFinite(result.normalized));
    return result.raw;
  };

  const strongPeers = { ETHUSDT: candles(80, 60, 0.02), SOLUSDT: candles(80, 30, 0.015) };
  const weakPeers = { ETHUSDT: candles(80, 60, -0.02), SOLUSDT: candles(80, 30, -0.015) };
  assert.ok(read(strongPeers) < read(weakPeers), 'skor relatif harus turun saat peer lebih kuat');
  assert.ok(Number.isFinite(read({})), 'fallback tanpa peer harus tetap aman');
  assert.ok(Number.isFinite(read({ ETHUSDT: candles(3, 60, 0.01) })), 'peer belum lengkap -> fallback');

  const tsmom = engine.evaluateAll(input()).formulas.find((item) => item.id === 'tsmom_signal');
  assert.equal(tsmom.role, 'RET');
  assert.ok(tsmom.raw === null || Number.isFinite(tsmom.normalized));
});

test('registry has no fixed formula cap and evaluates 230+ registered formulas', async () => {
  const source = readFileSync(
    join(__dirname, '..', 'src', 'quant', 'QuantTradingView.tsx'),
    'utf8',
  );
  assert.match(source, /registryScoreNodes/);
  assert.match(source, /Math\.max\(this\.options\.engine\.listFormulas\(\)\.length, snapshot\.formulas\.length\)/);
  assert.match(source, /Kapasitas dinamis/);
  assert.doesNotMatch(source, /max-height:212px/);
  assert.doesNotMatch(source, /slice\(0,\s*20\)/);
  assert.doesNotMatch(source, /FORMULA_SLOTS/);

  const quant = await loadEngine();
  const engine = quant.createDefaultEngine();
  const extra = Array.from({ length: 447 }, (_, index) => ({
    id: `future_batch_formula_${index}`,
    name: `Future Batch Formula ${index}`,
    category: 'return_momentum_volatility',
    role: 'SIGNAL',
    weight: 0.2,
    evaluate: () => 0.1,
  }));
  for (const definition of extra) engine.registerFormula(definition);
  const snapshot = engine.evaluateAll(input());
  assert.equal(snapshot.formulas.length, 625);
  assert.equal(new Set(snapshot.formulas.map((item) => item.id)).size, 625);
  assert.ok(snapshot.formulas.every((item) => Number.isFinite(item.normalized)));
});

test('batch-1 code stays paper-only and free of auth or network paths', async () => {
  const root = join(__dirname, '..', 'src', 'quant');
  for (const name of ['quantEngine.ts', 'QuantTradingView.tsx']) {
    const source = readFileSync(join(root, name), 'utf8');
    assert.doesNotMatch(source, /\bfetch\s*\(/, `${name} tidak boleh fetch`);
    assert.doesNotMatch(source, /live_trading\s*=\s*true/, `${name} tidak boleh live`);
    assert.doesNotMatch(source, /signInWith|login|password/, `${name} tidak boleh auth`);
  }
  const quant = await loadEngine();
  const snapshot = quant.createDefaultEngine().evaluateAll(input());
  assert.equal(snapshot.paperOnly, true);
  assert.equal(snapshot.liveTrading, false);
});

test('batch 24 registers 12 observed-data formulas with role and provenance contracts', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH24_FORMULA_IDS], BATCH24_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch24Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 12);
  assert.deepEqual(definitions.map((item) => item.id), BATCH24_IDS);
  assert.ok(definitions.every((item) => item.source === 'market' && item.isSimulated === false));
  assert.deepEqual(definitions.filter((item) => item.id.endsWith('_sizing')).map((item) => item.role),
    ['SIZING', 'SIZING', 'SIZING', 'SIZING']);
  assert.ok(definitions.filter((item) => item.id.endsWith('_risk_filter')).every((item) => item.role === 'RISK_FILTER'));
  const defaults = quant.createDefaultEngine().listFormulas().map((item) => item.id);
  for (const id of BATCH24_IDS) assert.ok(defaults.includes(id), `${id} harus aktif di engine default`);
});

test('batch 24 EQ-dependent rows fail closed while OHLCV/multi-asset rows stay finite', async () => {
  const quant = await loadEngine();
  const engine = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch24Formulas(engine);
  const snapshot = engine.evaluateAll(input());
  assert.equal(snapshot.formulas.length, 12);
  const values = Object.fromEntries(snapshot.formulas.map((item) => [item.id, item]));
  for (const id of ['information_ratio_risk_filter', 'deflated_sharpe_ratio_risk_filter',
    'fixed_fractional_sizing', 'fixed_ratio_sizing', 'cppi_sizing', 'zivot_andrews_risk_filter']) {
    assert.equal(values[id].raw, null, `${id} must not substitute OHLCV for strategy EQ`);
  }
  for (const result of snapshot.formulas) {
    assert.ok(result.raw === null || Number.isFinite(result.raw), result.id);
    assert.ok(result.normalized >= (result.role === 'SIGNAL' ? -1 : 0), result.id);
    assert.ok(result.normalized <= 1, result.id);
    assert.equal(result.source, 'market');
    assert.equal(result.isSimulated, false);
  }
  const now = 1_800_000_000_000;
  const equityCurve = Array.from({ length: 80 }, (_, index) => ({
    timestamp: now - (79 - index) * 300_000,
    equity: 10_000 * (1 + 0.001 * index),
  }));
  const withEquity = engine.evaluateAll(input({ equityCurve, now }));
  const eqValues = Object.fromEntries(withEquity.formulas.map((item) => [item.id, item.raw]));
  for (const id of ['fixed_fractional_sizing', 'fixed_ratio_sizing', 'cppi_sizing']) {
    assert.ok(eqValues[id] !== null && eqValues[id] >= 0 && eqValues[id] <= 0.25, id);
  }
  const stale = engine.evaluateAll(input({ equityCurve: equityCurve.slice(0, 10), now }));
  assert.ok(stale.formulas.every((item) => item.raw === null || Number.isFinite(item.raw)));
});

test('batch 25 simulation formulas are explicitly flagged, deterministic and barrier-aware', async () => {
  const quant = await loadEngine();
  assert.deepEqual([...quant.BATCH25_FORMULA_IDS], BATCH25_IDS);
  const isolated = new quant.QuantFormulaEngine({}, false);
  quant.registerBatch25Formulas(isolated);
  const definitions = isolated.listFormulas();
  assert.equal(definitions.length, 7);
  assert.deepEqual(definitions.map((item) => item.id), BATCH25_IDS);
  assert.ok(definitions.every((item) => item.source === 'proxy_ohlcv' && item.isSimulated === true));
  const defaults = quant.createDefaultEngine().listFormulas().map((item) => item.id);
  for (const id of BATCH25_IDS) assert.ok(defaults.includes(id), `${id} harus aktif di engine default`);

  const engine = new quant.QuantFormulaEngine({ monteCarloPaths: 8, monteCarloSteps: 4 }, false);
  quant.registerBatch25Formulas(engine);
  const first = engine.evaluateAll(input()).formulas;
  const second = engine.evaluateAll(input()).formulas;
  assert.equal(first.length, 7);
  assert.ok(first.every((item) => item.raw === null || Number.isFinite(item.raw)));
  assert.ok(first.filter((item) => item.raw !== null).length >= 5, 'only the pair OU estimator may fail closed on synthetic data');
  assert.deepEqual(first.map((item) => item.raw), second.map((item) => item.raw));
  assert.ok(first.every((item) => item.source === 'proxy_ohlcv' && item.isSimulated === true));
  const wide = Object.fromEntries(first.map((item) => [item.id, item.raw]));
  const tight = new quant.QuantFormulaEngine({
    monteCarloPaths: 8, monteCarloSteps: 4, takeProfitPct: 0.0001, stopLossPct: 0.0001,
  }, false);
  quant.registerBatch25Formulas(tight);
  for (const id of ['antithetic_variates_risk_filter', 'quasi_monte_carlo_sobol_risk_filter']) {
    const score = tight.evaluateAll(input()).formulas.find((item) => item.id === id)?.raw;
    assert.ok(score !== null && score !== undefined && score < (wide[id] ?? 0), `${id} harus turun saat barrier diperketat`);
  }
});
