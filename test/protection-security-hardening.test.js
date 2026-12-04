'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const signBody = async (query, secret) => {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(query));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
};

test('SEC-01: URL guard cannot be bypassed by substring, userinfo or non-https', async () => {
  const { BinanceFuturesTestnetAdapter } = await import('../src/protection/index.mts');
  const mk = (baseUrl, environment = 'testnet') => new BinanceFuturesTestnetAdapter({
    baseUrl, environment, apiKey: 'k', apiSecret: 's', fetchImpl: async () => { throw new Error('NO_NETWORK'); },
  });
  for (const url of [
    'https://fapi.binance.com/testnet',
    'https://testnet.evil.example',
    'https://testnet.binancefuture.com@evil.example',
    'https://evil.example/?x=testnet',
    'http://testnet.binancefuture.com',
    'https://testnet.binancefuture.com/sapi',
    'https://testnet.binancefuture.com?x=1',
    'https://user:pass@testnet.binancefuture.com',
  ]) {
    assert.throws(() => mk(url), /ENVIRONMENT_GUARD/, url);
  }
  assert.throws(() => mk('https://testnet.binancefuture.com', 'mock'), /only testnet is allowed here/);
  assert.throws(() => mk('https://testnet.binancefuture.com', 'live'), /only testnet is allowed here/);
  assert.doesNotThrow(() => mk('https://testnet.binancefuture.com'));
});

test('SEC-02: HMAC covers the exact sent query; timestamp uses server time and is never replayed', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const urls = [];
  let clock = fx.NOW_MS;
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const body = String(url).includes('/fapi/v1/time') ? { serverTime: fx.NOW_MS + 3000 }
      : { orderId: 1, clientOrderId: 'RDRTEST', status: 'NEW', executedQty: '0' };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const adapter = new lib.BinanceFuturesTestnetAdapter({ baseUrl: 'https://testnet.binancefuture.com',
    environment: 'testnet', apiKey: 'k', apiSecret: 'test-secret-placeholder',
    allowOrders: true, fetchImpl, now: () => clock });
  const intent = lib.reduceIntent({ client_order_id: 'RDRTEST', policy_id: 'P', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'one-way', role: 'stop_loss', quantity: 2, trigger_price: 90,
    close_position: false, generation: 0, at: fx.iso(), reason: 'hmac test' });
  await adapter.submit(intent);
  clock += 1000;
  await adapter.submit(intent);

  assert.equal(urls.length, 3);
  for (let i = 1; i < urls.length; i += 1) {
    const url = new URL(urls[i]);
    const query = url.search.slice(1);
    const idx = query.lastIndexOf('&signature=');
    assert.ok(idx > 0);
    const signedQuery = query.slice(0, idx);
    const signature = query.slice(idx + '&signature='.length);
    assert.equal(signature, await signBody(signedQuery, 'test-secret-placeholder'));
    const params = new URLSearchParams(signedQuery);
    assert.equal(params.get('recvWindow'), '5000');
    assert.equal(params.get('timestamp'), String(fx.NOW_MS + 3000 + (i === 2 ? 1000 : 0)));
  }
  assert.notEqual(urls[1], urls[2], 'retries/repeats must carry a fresh timestamp and signature');
});

test('SEC-03: clock drift and rate limits fail closed with bounded, scrubbed retries', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const intent = lib.reduceIntent({ client_order_id: 'RDRTEST2', policy_id: 'P', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'one-way', role: 'stop_loss', quantity: 2, trigger_price: 90,
    close_position: false, generation: 0, at: fx.iso(), reason: 'rate test' });
  const drifted = new lib.BinanceFuturesTestnetAdapter({ baseUrl: 'https://testnet.binancefuture.com',
    environment: 'testnet', apiKey: 'k', apiSecret: 's', allowOrders: true,
    now: () => fx.NOW_MS, clock_drift_tolerance_ms: 5000,
    fetchImpl: async () => new Response(JSON.stringify({ serverTime: fx.NOW_MS + 60000 }), { status: 200 }) });
  await assert.rejects(() => drifted.readPosition('BTCUSDT', 'LONG'), /CLOCK_DRIFT_TOO_LARGE/);

  let calls = 0;
  const sleeps = [];
  const limited = new lib.BinanceFuturesTestnetAdapter({ baseUrl: 'https://testnet.binancefuture.com',
    environment: 'testnet', apiKey: 'k', apiSecret: 's', allowOrders: true, max_retries: 2,
    now: () => fx.NOW_MS, sleep: async (ms) => { sleeps.push(ms); },
    fetchImpl: async (url) => {
      calls += 1;
      if (String(url).includes('/fapi/v1/time')) {
        return new Response(JSON.stringify({ serverTime: fx.NOW_MS }), { status: 200 });
      }
      if (calls === 2) {
        return new Response(JSON.stringify({ code: -1003, msg: 'rate limit' }),
          { status: 429, headers: { 'retry-after': '0' } });
      }
      return new Response(JSON.stringify({ orderId: 7, status: 'NEW', executedQty: '0' }), { status: 200 });
    } });
  const ok = await limited.submit(intent);
  assert.equal(ok.status, 'accepted');
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], 0);

  const exhausted = new lib.BinanceFuturesTestnetAdapter({ baseUrl: 'https://testnet.binancefuture.com',
    environment: 'testnet', apiKey: 'k', apiSecret: 's', allowOrders: true, max_retries: 1,
    now: () => fx.NOW_MS, sleep: async () => {},
    fetchImpl: async (url) => String(url).includes('/fapi/v1/time')
      ? new Response(JSON.stringify({ serverTime: fx.NOW_MS }), { status: 200 })
      : new Response(JSON.stringify({ code: -1003, msg: 'rate limit' }), { status: 429 }) });
  const failed = await exhausted.submit(intent);
  assert.equal(failed.status, 'rejected');
  assert.equal(failed.reason_code, 'RATE_LIMIT_RETRIES_EXHAUSTED');
  assert.equal(failed.classification, 'exchange_timeout');
});

test('SEC-04: secrets embedded in values are scrubbed before audit', async () => {
  const lib = await import('../src/protection/index.mts');
  const out = lib.redact({ message: 'GET https://x/fapi?api_key=LEAK_KEY&signature=LEAK_SIG Authorization: Bearer LEAK_TOKEN' });
  assert.equal(out.includes('LEAK_KEY'), false);
  assert.equal(out.includes('LEAK_SIG'), false);
  assert.equal(out.includes('LEAK_TOKEN'), false);
  assert.equal(lib.scrubString('x-mbx-apikey: LEAK_HEADER').includes('LEAK_HEADER'), false);
});

test('SEC-05: reduce-only, close-position and positionSide semantics are enforced', async () => {
  const lib = await import('../src/protection/index.mts');
  const base = { client_order_id: 'RDRSEM', policy_id: 'P', symbol: 'BTCUSDT', side: 'LONG',
    position_mode: 'one-way', role: 'stop_loss', quantity: 2, trigger_price: 90,
    close_position: false, generation: 0, at: '2026-12-04T00:00:00Z', reason: 'test' };
  const valid = lib.reduceIntent(base);
  assert.doesNotThrow(() => lib.assertReduceSemantics(valid, 'one-way'));
  assert.throws(() => lib.assertReduceSemantics({ ...valid, reduce_only: false }, 'one-way'), /REDUCE_ONLY_REQUIRED/);
  assert.throws(() => lib.assertReduceSemantics({ ...valid, position_side: 'LONG' }, 'one-way'), /ONE_WAY_POSITION_SIDE_FORBIDDEN/);
  assert.throws(() => lib.assertReduceSemantics({ ...valid, position_side: null }, 'hedge'), /HEDGE_POSITION_SIDE_REQUIRED/);
  assert.throws(() => lib.assertReduceSemantics({ ...valid, order_side: 'BUY', position_side: 'LONG' }, 'hedge'), /REDUCE_SIDE_MISMATCH/);
  assert.throws(() => lib.assertReduceSemantics({ ...valid, close_position: true, quantity: 2 }, 'one-way'), /CLOSE_POSITION_WITH_QUANTITY/);
});

test('SEC-06: callers cannot mutate engine state; corrupt durable state is rejected', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, engine, policy: pol, storage, filters } = await fx.setup();
  await engine.install(pol);
  const exposed = engine.getState();
  exposed.kill_switch = true;
  exposed.acknowledged.length = 0;
  assert.equal(engine.getState().kill_switch, false);
  assert.ok(engine.getState().acknowledged.length > 0);

  const stored = JSON.parse(storage.read(`${pol.symbol}|${pol.side}|${pol.position_mode}`));
  stored.acknowledged[0].reduce_only = false;
  storage.write(stored.position_key, JSON.stringify(stored));
  assert.equal(lib.isProtectionRecord(stored), false);
  const restarted = new lib.ProtectionEngine({ adapter, store: new lib.DurableStateStore(storage),
    filters, now: () => fx.NOW_MS });
  assert.throws(() => restarted.boot(pol), /DURABLE_STATE_INVALID_OR_MISSING/);

  storage.write(stored.position_key, '{broken json');
  assert.throws(() => restarted.boot(pol), /DURABLE_STATE_INVALID_OR_MISSING/);
});

test('SEC-07: stale/invalid AI proposals and kill switch are fail-closed', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const stale = await engine.proposeAiUpdate(fx.proposal({ stop_price: 95, observed_at: fx.iso(-60000) }));
  assert.equal(stale.ok, false);
  assert.ok(stale.reasons.includes('PROPOSAL_STALE'));
  const invalid = await engine.proposeAiUpdate(fx.proposal({ stop_price: 95, observed_at: 'not-a-date' }));
  assert.equal(invalid.ok, false);
  assert.ok(invalid.reasons.includes('PROPOSAL_TIMESTAMP_INVALID'));

  engine.killSwitch(true);
  const blocked = await engine.proposeAiUpdate(fx.proposal({ proposal_id: 'AI-2', stop_price: 95 }));
  assert.equal(blocked.ok, false);
  const halted = await engine.onMarketTick(await adapter.readPosition(pol.symbol, 'LONG'));
  assert.ok(halted.reasons.includes('ENGINE_HALTED'));
  const reconcile = await engine.reconcile();
  assert.ok(reconcile.reasons.includes('KILL_SWITCH_ACTIVE'));
  assert.equal(engine.canOpenEntry(), false);
});

test('SEC-08: pending idempotency resolves from exchange after a crash; fresh pending blocks', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const { adapter, storage, engine, policy: pol, filters } = await fx.setup();
  await engine.install(pol);
  const key = `${pol.symbol}|${pol.side}|${pol.position_mode}`;
  const stored = JSON.parse(storage.read(key));
  const clientOrderId = stored.desired[0].client_order_id;
  const submitCount = adapter.submitCount();

  stored.idempotency[clientOrderId] = { key: clientOrderId, status: 'pending',
    result_ack: null, created_at: '2026-12-03T00:00:00.000Z' };
  storage.write(key, JSON.stringify(stored));
  const recovered = new lib.ProtectionEngine({ adapter, store: new lib.DurableStateStore(storage),
    filters, now: () => fx.NOW_MS });
  recovered.restore(key);
  const result = await recovered.install(pol);
  assert.equal(result.ok, true, result.reasons.join(','));
  assert.equal(adapter.submitCount(), submitCount, 'crash recovery must not resubmit');

  stored.idempotency[clientOrderId].created_at = fx.iso();
  storage.write(key, JSON.stringify(stored));
  const fresh = new lib.ProtectionEngine({ adapter, store: new lib.DurableStateStore(storage),
    filters, now: () => fx.NOW_MS });
  fresh.restore(key);
  const blocked = await fresh.install(pol);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.includes('IDEMPOTENCY_PENDING'));
});

test('SEC-09: failed old-order cancel keeps old protection and refuses to advance state', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup({ faults: { drop_next_cancel: true } });
  await engine.install(pol);
  adapter.applyPrice(120);
  const before = engine.getState().acknowledged.find((o) => o.role === 'stop_loss');
  const result = await engine.proposeAiUpdate(fx.proposal({ stop_price: 110 }));
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((r) => r.startsWith('OLD_CANCEL_NOT_ACKED')));
  const state = engine.getState();
  assert.equal(state.state, 'FIXED_PROTECTED');
  assert.ok(state.acknowledged.some((o) => o.order_id === before.order_id), 'old stop must remain tracked');
  assert.ok(state.acknowledged.some((o) => o.trigger_price === 110), 'new stop is also live');
});

test('SEC-11: native trailing maps to verified Algo Order semantics (mock signed call)', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const lib = await fx.load();
  const intent = lib.nativeTrailingIntent({ client_order_id: 'RDRTRAIL', policy_id: 'P', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'hedge', quantity: 1, activate_price: 120, callback_rate: 1.5,
    generation: 1, at: fx.iso(), reason: 'native trailing' });
  assert.equal(lib.isProtectionIntent(intent), true);
  assert.equal(intent.role, 'trailing_stop');
  assert.equal(intent.activate_price, 120);
  assert.throws(() => lib.nativeTrailingIntent({ client_order_id: 'X', policy_id: 'P', symbol: 'BTCUSDT',
    side: 'LONG', position_mode: 'one-way', quantity: 1, activate_price: 120, callback_rate: 25,
    generation: 1, at: fx.iso(), reason: 'bad' }), /INVALID_NATIVE_TRAILING_CALLBACK_RATE/);

  const urls = [];
  const adapter = new lib.BinanceFuturesTestnetAdapter({ baseUrl: 'https://demo-fapi.binance.com',
    environment: 'testnet', apiKey: 'k', apiSecret: 's', allowOrders: true, now: () => fx.NOW_MS,
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify(String(url).includes('/fapi/v1/time')
        ? { serverTime: fx.NOW_MS } : { algoId: 9, status: 'NEW' }), { status: 200 });
    } });
  const ack = await adapter.submit(intent);
  assert.equal(ack.status, 'accepted');
  const params = new URL(new URL(urls[1]).pathname + '?' + new URL(urls[1]).search.slice(1), 'https://x');
  assert.equal(new URL(urls[1]).pathname, '/fapi/v1/algoOrder');
  assert.equal(params.searchParams.get('algoType'), 'CONDITIONAL');
  assert.equal(params.searchParams.get('type'), 'TRAILING_STOP_MARKET');
  assert.equal(params.searchParams.get('activatePrice'), '120');
  assert.equal(params.searchParams.get('callbackRate'), '1.5');
  assert.equal(params.searchParams.get('positionSide'), 'LONG');
  assert.equal(params.searchParams.get('reduceOnly'), null, 'hedge mode must not send reduceOnly');
  assert.equal(params.searchParams.get('stopPrice'), null);
});

test('SEC-10: reconciliation with no verified coverage reports failure and stays unprotected', async () => {
  const fx = await import('./protection-fixtures.mjs');
  const { adapter, engine, policy: pol } = await fx.setup();
  await engine.install(pol);
  const orders = await adapter.readOpenOrders(pol.symbol);
  for (const order of orders) await adapter.cancel(order.order_id, order.client_order_id, pol.symbol);
  adapter.setFaults({ ack_timeout: true });
  const result = await engine.reconcile();
  assert.equal(result.ok, false);
  assert.ok(result.reasons.includes('ACK_TIMEOUT') || result.reasons.includes('NO_ACKNOWLEDGED_COVERAGE'));
  assert.equal(result.protected, false);
});
