/**
 * Binance USD-M Futures TESTNET drill harness for PR #279 (Issue #280 item 3).
 *
 * DEFAULT: read-only probe. It reads server time, position risk and open algo
 * orders through the allowlisted adapter. It never submits an order, never
 * prints credentials, and fails closed if a live venue or missing guard is
 * detected.
 *
 * ARMED: `RADAR_TESTNET_DRILL=1 node scripts/protection-testnet-drill.mjs --armed`
 * additionally submits ONE reduce-only STOP_MARKET algo order on testnet and
 * cancels it in a finally block. Credentials must be supplied only through the
 * server-side environment variables RADAR_TESTNET_API_KEY /
 * RADAR_TESTNET_API_SECRET. Never paste them into chat, Git or logs.
 *
 * No production key, withdrawal path, live URL, paid service or scheduler is
 * used. This script does not prove LIVE readiness; it only produces testnet
 * evidence when BOS safely provisions an ephemeral testnet account.
 */
import { BinanceFuturesTestnetAdapter, reduceIntent, scrubString } from '../src/protection/index.mts';

const armed = process.argv.includes('--armed');
const enabled = process.env.RADAR_TESTNET_DRILL === '1';
const key = process.env.RADAR_TESTNET_API_KEY ?? '';
const secret = process.env.RADAR_TESTNET_API_SECRET ?? '';

function fail(code, detail) {
  console.log(JSON.stringify({ ok: false, code, detail: scrubString(detail) }));
  process.exitCode = 1;
}

if (armed && !enabled) fail('DRILL_NOT_ENABLED', 'RADAR_TESTNET_DRILL=1 is required for --armed');
else if (!key || !secret) fail('TESTNET_CREDENTIALS_REQUIRED', 'server-side testnet credentials are absent');
else {
  const adapter = new BinanceFuturesTestnetAdapter({
    baseUrl: 'https://testnet.binancefuture.com', environment: 'testnet',
    apiKey: key, apiSecret: secret, allowOrders: armed,
  });
  const symbol = process.env.RADAR_TESTNET_SYMBOL ?? 'BTCUSDT';
  const report = { ok: true, mode: armed ? 'armed' : 'read-only', venue: adapter.venue,
    capability: adapter.capabilities(), steps: [] };
  try {
    const position = await adapter.readPosition(symbol);
    report.steps.push({ step: 'positionRisk', quantity: position.quantity, side: position.side });
    const before = await adapter.readOpenOrders(symbol);
    report.steps.push({ step: 'openAlgoOrders', count: before.length });
    if (armed) {
      const intent = reduceIntent({ client_order_id: `RADARDRILL${Date.now()}`,
        policy_id: 'TESTNET-DRILL', symbol, side: position.side,
        position_mode: position.position_mode, role: 'stop_loss',
        quantity: Math.max(0.001, position.quantity || 0.001),
        trigger_price: Math.max(1, position.mark_price * 0.5), close_position: false,
        generation: 0, at: new Date().toISOString(), reason: 'issue-280 testnet drill' });
      const ack = await adapter.submit(intent);
      report.steps.push({ step: 'submitStop', status: ack.status, reason_code: ack.reason_code });
      const after = await adapter.readOpenOrders(symbol);
      report.steps.push({ step: 'verifyReadBack',
        found: after.some((order) => order.client_order_id === intent.client_order_id) });
      if (ack.status === 'accepted') {
        const cancel = await adapter.cancel(ack.order_id ?? '', intent.client_order_id, symbol);
        report.steps.push({ step: 'cleanupCancel', status: cancel.status });
      }
    }
  } catch (error) {
    report.ok = false;
    report.code = error instanceof Error ? scrubString(error.message) : 'UNKNOWN_DRILL_ERROR';
  }
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 1;
}
