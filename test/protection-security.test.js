'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('S11: tick size, step size and min-notional filters fail closed', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const filters = { tick_size: 0.5, step_size: 0.5, min_quantity: 0.1, max_quantity: 1000, min_notional: 500 };
  const blocked = await fx.setup({ filters });
  const result = await blocked.engine.install(blocked.policy);
  assert.equal(result.ok, false);
  assert.ok(result.reasons.includes('FILTER_MIN_NOTIONAL'));
  assert.equal(blocked.adapter.getOpenOrders().length, 0);

  const loose = await fx.setup({ filters: { ...filters, min_notional: 10 } });
  await loose.engine.install(loose.policy);
  const offTick = lib.reduceIntent({ client_order_id: 'OFFTICK-1', policy_id: loose.policy.policy_id,
    symbol: 'BTCUSDT', side: 'LONG', position_mode: 'one-way', role: 'stop_loss', quantity: 1,
    trigger_price: 90.2, close_position: false, generation: 9, at: fx.iso(), reason: 'filter test' });
  const ack = await loose.adapter.submit(offTick);
  assert.equal(ack.status, 'rejected');
  assert.ok(ack.reason_code.includes('TICK'));
  assert.equal(loose.adapter.getOpenOrders().filter((o) => o.role === 'stop_loss').length, 1);
  assert.equal(lib.roundToStep(90.24, 0.5, 'nearest'), 90);
  assert.equal(lib.roundToStep(2.3, 0.5, 'floor'), 2);
  assert.equal(lib.isOnStep(90.2, 0.1), true);
  assert.equal(lib.isOnStep(90.25, 0.5), false);
});

test('S14: testnet adapter has no withdrawal path and live venue is blocked', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(String(url));
    const body = String(url).includes('positionRisk')
      ? [{ symbol: 'BTCUSDT', positionAmt: '2', entryPrice: '100', markPrice: '100',
        liquidationPrice: '50', marginType: 'isolated', positionSide: 'BOTH', time: fx.NOW_MS }]
      : String(url).includes('openOrders') ? []
        : String(url).includes('exchangeInfo')
          ? { symbols: [{ symbol: 'BTCUSDT', filters: [
            { filterType: 'PRICE_FILTER', tickSize: '0.1' },
            { filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1', maxQty: '1000' },
            { filterType: 'MIN_NOTIONAL', notional: '10' },
          ] }] }
          : { orderId: 1, clientOrderId: 'RDRTEST', status: 'NEW', executedQty: '0' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const adapter = new lib.BinanceFuturesTestnetAdapter({
    baseUrl: 'https://testnet.binancefuture.com', environment: 'testnet',
    apiKey: 'test-key-placeholder', apiSecret: 'test-secret-placeholder',
    allowOrders: true, fetchImpl: fakeFetch,
  });
  const oneWay = await adapter.readPosition('BTCUSDT', 'LONG');
  assert.equal(oneWay.position_mode, 'one-way', 'BOTH means one-way mode on Binance');
  const inventory = await adapter.listOpenPositions();
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0].position_mode, 'one-way');
  assert.equal(inventory[0].side, 'LONG');
  await adapter.readOpenOrders('BTCUSDT');
  await adapter.readFilters('BTCUSDT');
  const intent = lib.reduceIntent({ client_order_id: 'RDRTEST', policy_id: 'POL-1', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'one-way', role: 'stop_loss', quantity: 2, trigger_price: 90,
    close_position: false, generation: 0, at: fx.iso(), reason: 'path test' });
  const ack = await adapter.submit(intent);
  assert.equal(ack.status, 'accepted');
  assert.ok(urls.length === 5);
  for (const url of urls) {
    assert.equal(/withdraw|sapi|transfer/i.test(url), false);
    assert.equal(url.includes('fapi.binance.com'), false);
    assert.ok(/\/(fapi\/v2\/positionRisk|fapi\/v1\/openOrders|fapi\/v1\/exchangeInfo|fapi\/v1\/order)\?/.test(url));
  }

  const flatAdapter = new lib.BinanceFuturesTestnetAdapter({
    baseUrl: 'https://testnet.binancefuture.com', environment: 'testnet',
    apiKey: 'test-key-placeholder', apiSecret: 'test-secret-placeholder',
    fetchImpl: async () => new Response(JSON.stringify([{
      symbol: 'BTCUSDT', positionAmt: '0', entryPrice: '0', markPrice: '100',
      liquidationPrice: '0', marginType: 'isolated', positionSide: 'BOTH', time: fx.NOW_MS,
    }]), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const flat = await flatAdapter.readPosition('BTCUSDT', 'LONG');
  assert.equal(flat.quantity, 0);
  assert.equal(flat.entry_price, 0);
  assert.equal(lib.isPositionSnapshot(flat), true);
  assert.equal((await flatAdapter.listOpenPositions()).length, 0);

  const hedgeAdapter = new lib.BinanceFuturesTestnetAdapter({
    baseUrl: 'https://testnet.binancefuture.com', environment: 'testnet',
    apiKey: 'test-key-placeholder', apiSecret: 'test-secret-placeholder',
    fetchImpl: async () => new Response(JSON.stringify([{
      symbol: 'BTCUSDT', positionAmt: '-2', entryPrice: '100', markPrice: '99',
      liquidationPrice: '150', marginType: 'cross', positionSide: 'SHORT', time: fx.NOW_MS,
    }]), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  const hedgeShort = await hedgeAdapter.readPosition('BTCUSDT', 'SHORT');
  assert.equal(hedgeShort.side, 'SHORT');
  assert.equal(hedgeShort.position_mode, 'hedge');
  assert.equal(hedgeShort.margin_mode, 'cross');
  assert.equal((await hedgeAdapter.listOpenPositions()).length, 1);

  assert.equal(typeof adapter.withdraw, 'undefined');
  assert.throws(() => new lib.BinanceFuturesTestnetAdapter({
    baseUrl: 'https://fapi.binance.com', environment: 'testnet',
    apiKey: 'x', apiSecret: 'y', fetchImpl: fakeFetch,
  }), /live venue blocked/);
  assert.throws(() => new lib.BinanceFuturesTestnetAdapter({
    baseUrl: 'https://testnet.binancefuture.com', environment: 'live',
    apiKey: 'x', apiSecret: 'y', fetchImpl: fakeFetch,
  }), /only testnet\/mock/);
  const gated = new lib.BinanceFuturesTestnetAdapter({
    baseUrl: 'https://testnet.binancefuture.com', environment: 'testnet',
    apiKey: 'x', apiSecret: 'y', fetchImpl: fakeFetch,
  });
  await assert.rejects(() => gated.submit(intent), /ORDER_SUBMISSION_DISABLED/);
});

test('S15: no paid provider or paid infrastructure is selectable', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  assert.equal(lib.APPROVED_FREE_PROVIDERS.some((p) => /openai|paid|gpt|claude/i.test(p)), false);
  const { engine, policy: pol } = await fx.setup();
  engine.setQuota(true, 'openai-paid');
  const audit = engine.getState().audit;
  assert.ok(audit.some((a) => a.action === 'paid_provider_rejected' && a.decision === 'rejected'));
  const blocked = await engine.proposeAiUpdate(fx.proposal({ provider: 'openai-paid', stop_price: 95 }));
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.includes('PAID_OR_UNAPPROVED_PROVIDER_BLOCKED'));
  assert.deepEqual([...pol.fallback.provider_allowlist], [...lib.APPROVED_FREE_PROVIDERS]);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'protection', 'exchange-adapter.mts'), 'utf8');
  assert.equal(/sapi\/v1\/withdraw|withdraw\?/i.test(source), false);
});

test('contracts, provenance, redaction and fail-closed validation', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const pol = fx.policy();
  const snap = fx.snapshot();
  assert.equal(lib.isExitPolicyV1(pol), true);
  assert.equal(lib.isExitPolicyV1({ ...pol, initial_risk: -1 }), false);
  assert.equal(lib.isPositionSnapshot(snap), true);
  assert.equal(lib.isPositionSnapshot({ ...snap, quantity: 0, entry_price: 0 }), true);
  assert.equal(lib.isPositionSnapshot({ ...snap, quantity: 0, entry_price: -1 }), false);
  assert.equal(lib.isPositionSnapshot({ ...snap, mark_price: 0 }), false);
  assert.equal(lib.redact({ api_key: 'DO-NOT-LEAK', secret: 'DO-NOT-LEAK', note: 'ok' }).includes('DO-NOT-LEAK'), false);

  const { adapter, engine } = await fx.setup();
  await engine.install(pol);
  for (const event of engine.getState().audit) {
    assert.equal(event.redacted, true);
    assert.equal(typeof event.provenance_ref, 'string');
    assert.equal(/api[_-]?key|secret|password/i.test(JSON.stringify(event)), false);
  }
  const intent = engine.getState().desired[0];
  const base = { policy: pol, snapshot: snap, intent, previous_stop: 90, actor: 'system', provider: null,
    quota_available: true, kill_switch: false, now_ms: fx.NOW_MS, state: 'FIXED_PROTECTED', target_state: null,
    filters: fx.FILTERS };
  assert.equal(lib.validateProtectionChange(base).ok, true);
  assert.ok(lib.validateProtectionChange({ ...base, kill_switch: true }).reasons.includes('KILL_SWITCH_ACTIVE'));
  assert.ok(lib.validateProtectionChange({ ...base,
    snapshot: { ...snap, observed_at: fx.iso(-60000) } }).reasons.includes('STALE_MARKET_DATA'));
  assert.ok(lib.validateProtectionChange({ ...base, actor: 'nexus', provider: 'openai-paid',
    quota_available: true }).reasons.includes('PAID_OR_UNAPPROVED_PROVIDER_BLOCKED'));
  assert.equal(lib.canTransition('CLOSED_CONFIRMED', 'FIXED_PROTECTED'), false);
  assert.equal(lib.canTransition('FIXED_PROTECTED', 'RUNNER_ARMING'), true);
  assert.equal(adapter.capabilities().environment, 'mock');
  assert.equal(lib.BINANCE_FUTURES_TESTNET.paper_only, true);
  assert.equal(lib.BINANCE_FUTURES_TESTNET.oco_or_bracket, 'unverified');
});
