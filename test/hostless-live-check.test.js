'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeSnapshot, summarizeQuantWorkspace, summarizeOrderAdapter } = require('../scripts/hostless-live-check');

test('Hostless diagnostics expose only safe on-chain and GoPlus configuration status', () => {
  const result = summarizeSnapshot({
    status: 'success',
    stale: false,
    news: [{ title: 'headline' }],
    health: {
      news: { ok: true },
      news_sources: [{ host: 'example.org', ok: true, count: 1 }],
      onchain: { ok: true, error: null },
      onchain_trending: { ok: false, error: 'ONCHAIN_RATE_LIMITED' }
    },
    early_gems: [{ id: 'solana:pool-a' }],
    early_gems_meta: { fetched_at: '2026-11-23T12:00:00.000Z', source: 'CoinGecko Onchain / GeckoTerminal', trending_error: 'ONCHAIN_RATE_LIMITED' },
    config_needed: {
      early_gems_enabled: true,
      onchain_key: false,
      onchain_refresh_min: 60,
      goplus_enabled: true,
      goplus_usage: { day_count: 3, month_count: 20, daily_limit: 1000, monthly_limit: 5000 }
    }
  });
  assert.equal(result.early_gems.enabled, true);
  assert.equal(result.early_gems.coingecko_key_configured, true);
  assert.equal(result.early_gems.pool_count, 1);
  assert.equal(result.early_gems.trending_health.ok, false);
  assert.equal(result.goplus.credentials_configured, true);
  assert.equal(result.goplus.day_count, 3);
  assert.equal(JSON.stringify(result).includes('APP_SECRET'), false);
});

test('Hostless diagnostics distinguish missing configuration from configured false values', () => {
  const result = summarizeSnapshot({ config_needed: { onchain_key: true, goplus_enabled: false } });
  assert.equal(result.early_gems.coingecko_key_configured, false);
  assert.equal(result.goplus.credentials_configured, false);
  assert.equal(result.early_gems.pool_count, 0);
});

test('Hostless provider diagnostics summarize Binance Futures and DEX without exposing raw payloads', () => {
  const { summarizeDerivatives, summarizeDex } = require('../scripts/hostless-live-check');
  const derivatives = summarizeDerivatives({ data: {
    status: 'success', symbol: 'BTCUSDT', partial: true,
    data: { funding: {}, open_interest: {}, open_interest_history: [], taker_flow: null },
    sources: { funding: { ok: true }, taker_flow: { ok: false, error: 'UPSTREAM_ERROR' } }
  } }, 200);
  assert.equal(derivatives.status, 'success');
  assert.equal(derivatives.partial, true);
  assert.equal(derivatives.metrics.funding, true);
  assert.equal(derivatives.metrics.taker_flow, false);
  assert.equal(derivatives.sources.taker_flow.error, 'UPSTREAM_ERROR');
  const dex = summarizeDex({ data: { status: 'success', pair_count: 0, same_pool_found: false } }, 200);
  assert.equal(dex.status, 'success');
  assert.equal(dex.pair_count, 0);
  assert.equal(dex.same_pool_found, false);
  assert.equal(JSON.stringify({ derivatives, dex }).includes('tokenAddress'), false);
});

const { evaluateHealth } = require('../scripts/hostless-live-check');
const healthyReport = () => ({
  ready: { http: 200, status: 'ready', storage: { status: 'ok', code: null } },
  snapshot: { http: 200, status: 'success', stale: false, last_ok: '2026-11-24T13:00:00.000Z',
    news_count: 2, news_health: { ok: true }, news_sources: [{ host: 'example.org', ok: true, count: 2 }] },
  provider_probes: {
    binance_futures: { http: 200, status: 'success', partial: false,
      metrics: { funding: true, open_interest: true, open_interest_history: true, taker_flow: true },
      sources: { funding: { ok: true }, open_interest: { ok: true }, open_interest_history: { ok: true }, taker_flow: { ok: true } } },
    dex_screener: { http: 200, status: 'success', pair_count: 1, same_pool_found: true }
  },
  quant_workspace: { page_http: 200, script_http: 200, bridge_present: true, dispatch_button_present: true, script_link_present: true, dispatch_action_present: true, task_status_action_present: true, no_order_policy_present: true },
  exchange_order_adapter: { http: 200, present: true, enabled: false, configured: false, ready: false, environment: 'testnet', live_orders_supported: false, live_trading_enabled: false }
});

test('live gate accepts ready storage and complete provider probes', () => {
  assert.deepEqual(evaluateHealth(healthyReport()), {
    storage: true, snapshot: true, news: true, binance_futures: true, dex_screener: true, quant_workspace: true, exchange_order_adapter: true
  });
});
test('live gate rejects storage errors and stale snapshots', () => {
  const report = healthyReport();
  report.ready.storage = { status: 'error', code: 'EROFS' };
  assert.equal(evaluateHealth(report).storage, false);
  report.ready.storage = { status: 'ok', code: null };
  report.snapshot.stale = true;
  assert.equal(evaluateHealth(report).snapshot, false);
});
test('live gate rejects partial Futures metrics and failed sources', () => {
  const report = healthyReport();
  report.provider_probes.binance_futures.partial = true;
  assert.equal(evaluateHealth(report).binance_futures, false);
  report.provider_probes.binance_futures.partial = false;
  report.provider_probes.binance_futures.sources.taker_flow.ok = false;
  assert.equal(evaluateHealth(report).binance_futures, false);
});
test('live gate rejects unvalidated DEX pool responses', () => {
  const report = healthyReport();
  report.provider_probes.dex_screener.same_pool_found = false;
  assert.equal(evaluateHealth(report).dex_screener, false);
});

test('Hostless LIVE Quant workspace probe detects the NEXUS dispatch panel without exposing page source',()=>{
 const result=summarizeQuantWorkspace(
  {http:200,text:'<section id="nexus-quant-bridge"><button id="nexus-quant-run"></button><script src="quant-nexus.js"></script></section>'},
  {http:200,text:"call({action:'quant_analyze'}); call({action:'quant_task_status'}); Testnet, live trading dan withdrawal tetap OFF"}
 );
 assert.equal(result.bridge_present,true);
 assert.equal(result.dispatch_action_present,true);
 assert.equal(result.no_order_policy_present,true);
 assert.equal(JSON.stringify(result).includes('access_token'),false);
});
test('LIVE gate rejects a deployment without the NEXUS Quant UI bridge',()=>{
 const report=healthyReport();
 report.quant_workspace.script_http=404;
 assert.equal(evaluateHealth(report).quant_workspace,false);
});

test('Hostless LIVE exchange probe requires a present Testnet-only adapter with live disabled',()=>{
 const response={http:200,data:{exchanges:{binance:{order_adapter:{enabled:false,ready:false,environment:'testnet',live_orders_supported:false,live_trading_enabled:false}}}}};
 const adapter=summarizeOrderAdapter(response);
 assert.equal(adapter.present,true);
 assert.equal(adapter.environment,'testnet');
 assert.equal(adapter.configured,false);
 assert.equal(adapter.live_orders_supported,false);
 assert.equal(adapter.live_trading_enabled,false);
 const report=healthyReport();
 report.exchange_order_adapter.enabled=true;
 report.exchange_order_adapter.live_trading_enabled=true;
 assert.equal(evaluateHealth(report).exchange_order_adapter,false);
});
