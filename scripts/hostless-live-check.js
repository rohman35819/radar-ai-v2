'use strict';
const baseUrl = process.env.RADAR_LIVE_URL || 'https://radar-ai-v2.hostless.app';

async function request(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const url = new URL(path, baseUrl);
    const response = await fetch(url, {
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
      signal: controller.signal
    });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { /* Keep only status metadata; never print raw response bodies. */ }
    return { http: response.status, data };
  } catch (error) {
    return { error: error && error.cause && error.cause.code || error && error.code || error && error.name || 'REQUEST_FAILED' };
  } finally {
    clearTimeout(timer);
  }
}

async function requestText(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const url = new URL(path, baseUrl);
    const response = await fetch(url, {
      headers: { accept: 'text/html,application/javascript,*/*', 'cache-control': 'no-cache' },
      signal: controller.signal
    });
    const text = await response.text();
    return { http: response.status, text };
  } catch (error) {
    return { error: error && error.cause && error.cause.code || error && error.code || error && error.name || 'REQUEST_FAILED' };
  } finally {
    clearTimeout(timer);
  }
}

function summarizeOrderAdapter(response) {
  const data = response && response.data || {};
  const adapter = data.exchanges && data.exchanges.binance && data.exchanges.binance.order_adapter || null;
  return {
    http: response && response.http || null,
    present: !!adapter,
    enabled: adapter ? adapter.enabled === true : null,
    configured: adapter ? adapter.configured === true : null,
    ready: adapter ? adapter.ready === true : null,
    environment: adapter && adapter.environment || null,
    live_orders_supported: adapter ? adapter.live_orders_supported === true : null,
    live_trading_enabled: adapter ? adapter.live_trading_enabled === true : null
  };
}

function summarizeQuantWorkspace(page, script) {
  const html = typeof page?.text === 'string' ? page.text : '';
  const js = typeof script?.text === 'string' ? script.text : '';
  return {
    page_http: page?.http || null,
    script_http: script?.http || null,
    bridge_present: html.includes('id="nexus-quant-bridge"'),
    dispatch_button_present: html.includes('id="nexus-quant-run"'),
    script_link_present: html.includes('quant-nexus.js'),
    dispatch_action_present: js.includes("action:'quant_analyze'"),
    task_status_action_present: js.includes("action:'quant_task_status'"),
    no_order_policy_present: js.includes('Testnet, live trading dan withdrawal tetap OFF')
  };
}

function summarizeSnapshot(snapshot) {
  const data = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const health = data.health && typeof data.health === 'object' ? data.health : {};
  const config = data.config_needed && typeof data.config_needed === 'object' ? data.config_needed : {};
  const meta = data.early_gems_meta && typeof data.early_gems_meta === 'object' ? data.early_gems_meta : {};
  const sources = Array.isArray(health.news_sources) ? health.news_sources : [];
  const news = Array.isArray(data.news) ? data.news : [];
  const newsHealth = health.news || null;
  const onchain = health.onchain || null;
  const trending = health.onchain_trending || null;
  const usage = config.goplus_usage && typeof config.goplus_usage === 'object' ? config.goplus_usage : {};
  const count = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
  return {
    status: data.status || null,
    stale: typeof data.stale === 'boolean' ? data.stale : null,
    last_refresh: data.last_refresh || null,
    last_ok: data.last_ok || null,
    news_count: news.length,
    news_health: newsHealth ? { ok: newsHealth.ok === true, error: newsHealth.error || null } : null,
    news_sources: sources.map((source) => ({
      host: source.host,
      ok: source.ok === true,
      count: count(source.count),
      error: source.error || null
    })),
    early_gems: {
      enabled: typeof config.early_gems_enabled === 'boolean' ? config.early_gems_enabled : null,
      coingecko_key_configured: config.onchain_key === false ? true : config.onchain_key === true ? false : null,
      refresh_min: count(config.onchain_refresh_min),
      pool_count: Array.isArray(data.early_gems) ? data.early_gems.length : 0,
      fetched_at: meta.fetched_at || null,
      source: meta.source || null,
      health: onchain ? { ok: onchain.ok === true, error: onchain.error || null } : null,
      trending_health: trending ? { ok: trending.ok === true, error: trending.error || null } : null,
      trending_error: meta.trending_error || null
    },
    goplus: {
      credentials_configured: typeof config.goplus_enabled === 'boolean' ? config.goplus_enabled : null,
      day_count: count(usage.day_count),
      month_count: count(usage.month_count),
      daily_limit: count(usage.daily_limit),
      monthly_limit: count(usage.monthly_limit)
    }
  };
}

function summarizeDerivatives(result, http) {
  const data = result && result.data && typeof result.data === 'object' ? result.data : {};
  const sources = data.sources && typeof data.sources === 'object' ? data.sources : {};
  return {
    http: http || null,
    status: data.status || null,
    symbol: data.symbol || 'BTCUSDT',
    partial: data.partial === true,
    metrics: {
      funding: !!data.data?.funding,
      open_interest: !!data.data?.open_interest,
      open_interest_history: Array.isArray(data.data?.open_interest_history),
      taker_flow: Array.isArray(data.data?.taker_flow)
    },
    sources: Object.fromEntries(Object.entries(sources).map(([key, value]) => [key, {
      ok: value?.ok === true,
      error: value?.error || null
    }])),
    error: data.code || result?.error || null
  };
}

function summarizeDex(result, http) {
  const data = result && result.data && typeof result.data === 'object' ? result.data : {};
  return {
    http: http || null,
    status: data.status || null,
    pair_count: Number.isFinite(Number(data.pair_count)) ? Number(data.pair_count) : null,
    same_pool_found: data.same_pool_found === true,
    error: data.code || result?.error || null
  };
}

async function main() {
  let host = 'invalid-url';
  try { host = new URL(baseUrl).host; } catch { /* Report invalid base without echoing environment value. */ }
  const [ready, snapshot, quantPage, quantScript, exchangeStatus] = await Promise.all([request('/api/ready'), request('/api/snapshot'), requestText('/quant.html'), requestText('/quant-nexus.js'), request('/api/exchanges/status')]);
  const pool = Array.isArray(snapshot.data?.early_gems)
    ? snapshot.data.early_gems.find((item) => item && item.network_id && item.token_address)
    : null;
  const [derivatives, dex] = await Promise.all([
    request('/api/market-intelligence/derivatives?symbol=BTCUSDT'),
    pool ? request('/api/market-intelligence/dexscreener?' + new URLSearchParams({
      network: String(pool.network_id), token: String(pool.token_address), pool: String(pool.pool_address || '')
    })) : Promise.resolve({ error: 'NO_INDEXED_POOL_TO_PROBE' })
  ]);
  const report = {
    host,
    ready: {
      http: ready.http || null,
      error: ready.error || null,
      status: ready.data && ready.data.status || null,
      storage: ready.data && ready.data.storage || null
    },
    snapshot: {
      http: snapshot.http || null,
      error: snapshot.error || null,
      ...summarizeSnapshot(snapshot.data)
    },
    quant_workspace: summarizeQuantWorkspace(quantPage, quantScript),
    exchange_order_adapter: summarizeOrderAdapter(exchangeStatus),
    provider_probes: {
      binance_futures: summarizeDerivatives(derivatives, derivatives.http),
      dex_screener: summarizeDex(dex, dex.http),
      goplus: 'NOT_CALLED: credential status only; scheduled monitor does not consume GoPlus quota'
    }
  };
  const checks = evaluateHealth(report);
  report.checks = checks;
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (Object.values(checks).some((ok) => ok !== true)) process.exitCode = 1;
}

function evaluateHealth(report) {
  const ready = report && report.ready || {};
  const snapshot = report && report.snapshot || {};
  const providers = report && report.provider_probes || {};
  const storageOk = ready.http === 200 && ready.status === 'ready'
    && ready.storage && ready.storage.status === 'ok' && !ready.storage.code;
  const snapshotOk = snapshot.http === 200 && snapshot.status === 'success'
    && snapshot.stale === false && !!snapshot.last_ok;
  const newsOk = snapshot.news_health && snapshot.news_health.ok === true
    && Number(snapshot.news_count) > 0 && Array.isArray(snapshot.news_sources)
    && snapshot.news_sources.some((source) => source.ok === true && Number(source.count) > 0);
  const futures = providers.binance_futures || {};
  const futuresOk = futures.http === 200 && futures.status === 'success' && futures.partial === false
    && futures.metrics && futures.metrics.funding === true && futures.metrics.open_interest === true
    && futures.metrics.open_interest_history === true && futures.metrics.taker_flow === true
    && futures.sources && Object.keys(futures.sources).length >= 4
    && Object.values(futures.sources).every((source) => source && source.ok === true);
  const dex = providers.dex_screener || {};
  const quant = report && report.quant_workspace || {};
  const adapter = report && report.exchange_order_adapter || {};
  const orderAdapterOk = adapter.http === 200 && adapter.present === true && adapter.environment === 'testnet'
    && adapter.live_orders_supported === false && adapter.live_trading_enabled === false;
  const quantWorkspaceOk = quant.page_http === 200 && quant.script_http === 200 && quant.bridge_present === true
    && quant.dispatch_button_present === true && quant.script_link_present === true
    && quant.dispatch_action_present === true && quant.task_status_action_present === true
    && quant.no_order_policy_present === true;
  const dexOk = dex.http === 200 && dex.status === 'success'
    && Number(dex.pair_count) > 0 && dex.same_pool_found === true;
  return { storage: !!storageOk, snapshot: !!snapshotOk, news: !!newsOk, binance_futures: !!futuresOk, dex_screener: !!dexOk, quant_workspace: !!quantWorkspaceOk, exchange_order_adapter: !!orderAdapterOk };
}

if (require.main === module) main();
module.exports = { summarizeSnapshot, summarizeDerivatives, summarizeDex, summarizeQuantWorkspace, summarizeOrderAdapter, evaluateHealth };
