'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const AGENT = 'supabase/functions/nexus-quant-agent/index.ts';
const BATCH42 = 'supabase/functions/nexus-quant-agent/quant/quantFormulaBatch42.ts';
const RUNTIME = 'supabase/functions/nexus-agent-runtime/index.ts';
const LEDGER = 'supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql';

test('runtime supplies enough closed candles for every registered formula lookback', () => {
  const agent = read(AGENT);
  const batch42 = read(BATCH42);
  const limit = Number(agent.match(/const CANDLE_FETCH_LIMIT = (\d+);/)?.[1]);
  const minReturns = Number(batch42.match(/const MIN_RETURNS = (\d+);/)?.[1]);
  assert.ok(Number.isFinite(limit) && Number.isFinite(minReturns));
  assert.ok(limit >= minReturns + 1,
    `fetch limit ${limit} must cover ${minReturns} returns plus one candle`);
  assert.ok(agent.includes('limit: String(CANDLE_FETCH_LIMIT)'), 'all kline requests must use the shared limit');
  assert.ok(!agent.includes('limit=250'), 'stale 250-candle fetch must not remain');
  assert.ok(agent.includes('now, CANDLE_FETCH_LIMIT)'), 'all parsers must pass CANDLE_FETCH_LIMIT to the shared helper');
  assert.ok(read('supabase/functions/nexus-quant-agent/quant/futures-fetch.ts').includes('result.slice(-maxCandles)'),
    'shared parser cap must honour the supplied fetch limit');
});

test('browser and Edge engines register an identical formula catalogue', async () => {
  const [source, edge] = await Promise.all([
    import('../src/quant/quantEngine.ts'),
    import('../supabase/functions/nexus-quant-agent/quant/quantEngine.ts'),
  ]);
  const sourceIds = source.createDefaultEngine().listFormulas().map((item) => item.id);
  const edgeIds = edge.createDefaultEngine().listFormulas().map((item) => item.id);
  assert.equal(sourceIds.length, 200);
  assert.deepEqual(edgeIds, sourceIds, 'no formula may be registered in only one runtime');
  for (const batch of [42, 43, 44, 45]) {
    const ids = edge[`BATCH${batch}_FORMULA_IDS`];
    assert.ok(Array.isArray(ids) && ids.length > 0, `Batch${batch} ids must be exported by the Edge engine`);
    for (const id of ids) assert.ok(edgeIds.includes(id), `${id} missing from Edge runtime`);
  }
});

test('proposal ledger keeps replay, fencing and observability evidence', () => {
  const runtime = read(RUNTIME);
  const ledger = read(LEDGER);
  assert.match(runtime, /ict_decision: ictDecision \?/);
  assert.match(ledger, /on conflict do nothing returning id into v_id/);
  assert.match(ledger, /quant_ict_quant_decisions_candle_uidx/);
  assert.match(ledger, /status','existing'/);
  assert.match(ledger, /t\.lease_owner=p_worker/);
  assert.match(ledger, /t\.fencing_token=p_fencing_token/);
  assert.match(ledger, /reason_codes/);
  assert.match(ledger, /proposal_only/);
  assert.match(ledger, /force row level security/);
});
