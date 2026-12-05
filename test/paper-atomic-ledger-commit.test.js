'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const TASK = '11111111-1111-4111-8111-111111111111';
const SOURCE = '99999999-9999-4999-8999-999999999999';
const qty = 900 / 100.01;

function input() {
  const position = {
    id: 'paper-position-1', symbol: 'BTCUSDT', timeframe: 'M5', side: 'LONG',
    entryPrice: 100.01, marginUsd: 300, notionalUsd: 900, leverage: 3, quantity: qty,
    takeProfitPrice: 110, stopLossPrice: 95, openedAt: 1_760_000_000_000,
    score: 0.9, kellyFraction: 0.03, marginMode: 'ISOLATED',
  };
  return {
    task_id: TASK, source_task_id: SOURCE, fee_bps: 4, slippage_bps: 1,
    signal: {
      task_id: TASK, symbol: 'BTCUSDT', direction: 'LONG', compositeAlphaScore: 0.9,
      reference_price: 100, as_of: new Date(1_760_000_000_000).toISOString(),
      source_task_id: SOURCE, provenance_ref: SOURCE, valid: true,
    },
    fill: {
      fill_id: `${TASK}:paper-fill:entry`, intent_id: TASK, symbol: 'BTCUSDT', side: 'ENTRY',
      quantity: qty, reference_price: 100, execution_price: 100.01,
      fee_usd: 0.36, slippage_usd: 0.089991, realized_pnl_usd: 0,
      position_id: position.id, position_side: 'LONG', margin_usd: 300, leverage: 3,
      notional_usd: 900, timestamp: new Date(1_760_000_000_000).toISOString(), provenance_ref: SOURCE,
    },
    state: {
      status: 'SIGNAL_CONFIRMED', equityUsd: 10_000, realisedPnlUsd: 0,
      openPositions: [position], log: [], equityCurve: [], lastEvaluatedAt: 1_760_000_000_000,
      paperOnly: true, liveTrading: false,
    },
  };
}

test('atomic commit calls exactly one fenced SQL RPC with canonical payload', async () => {
  const { commitAtomicPaperCycle } = await import('../src/paper/atomic-ledger-commit.mts');
  let captured;
  const client = {
    async rpc(name, args) {
      captured = { name, args };
      return { data: { status: 'completed', task_id: TASK, revision: 1, equity_usd: 9999 }, error: null };
    },
  };
  const result = await commitAtomicPaperCycle(client, input(), { worker: 'nexus-edge-worker', fencing_token: 42 });
  assert.equal(result.status, 'completed');
  assert.equal(result.revision, 1);
  assert.equal(captured.name, 'nexus_commit_paper_cycle');
  assert.equal(captured.args.p_worker, 'nexus-edge-worker');
  assert.equal(captured.args.p_fencing_token, 42);
  assert.equal(captured.args.p_intent.side, 'ENTRY_LONG');
});

test('atomic commit refuses missing or invalid lease before RPC', async () => {
  const { commitAtomicPaperCycle } = await import('../src/paper/atomic-ledger-commit.mts');
  let calls = 0;
  const client = { async rpc() { calls += 1; return { data: null, error: null }; } };
  await assert.rejects(() => commitAtomicPaperCycle(client, input(), { worker: 'bad worker', fencing_token: 1 }), /PAPER_RPC_LEASE_INVALID/);
  await assert.rejects(() => commitAtomicPaperCycle(client, input(), { worker: 'worker', fencing_token: 0 }), /PAPER_RPC_LEASE_INVALID/);
  assert.equal(calls, 0);
});

test('atomic commit returns only safe generic failure when Supabase rejects', async () => {
  const { commitAtomicPaperCycle } = await import('../src/paper/atomic-ledger-commit.mts');
  const client = { async rpc() { return { data: null, error: { message: 'sensitive internal db detail' } }; } };
  await assert.rejects(
    () => commitAtomicPaperCycle(client, input(), { worker: 'worker', fencing_token: 5 }),
    /PAPER_RPC_COMMIT_FAILED/,
  );
});
