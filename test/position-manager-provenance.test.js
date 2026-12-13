'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./position-manager-fixtures.mjs');

const { PM_NOW } = fx;
const libPromise = import('../src/position-manager/index.mts');
const observationPromise = import('../src/exchange/observation.mts');

function memorySink() {
  const rows = [];
  return {
    rows,
    fail: false,
    status: 'recorded',
    async append(observation) {
      if (this.fail) throw new Error('PM_OBSERVATION_DB_DOWN');
      rows.push(observation);
      return { status: this.status };
    },
  };
}

test('PM-17: a public tick is signed, verified and appended before it is usable', async () => {
  const lib = await libPromise;
  const obs = await observationPromise;
  const sink = memorySink();
  const source = new lib.ProvenancePriceSource({
    inner: new lib.StaticPriceSource({ BTCUSDT: 103 }, () => PM_NOW, 'fixture-public'),
    sink, now: () => PM_NOW,
  });
  const tick = await source.price('BTCUSDT');
  assert.ok(tick && tick.price === 103);
  assert.equal(sink.rows.length, 1);
  const record = sink.rows[0];
  assert.equal(record.schema_version, 'market-observation.v1');
  assert.equal(record.source, 'binance:ticker');
  assert.equal(record.symbol, 'BTCUSDT');
  assert.equal(record.interval, '24h');
  assert.equal(record.provenance_ref, record.checksum);
  assert.equal(record.payload_hash, record.checksum);
  assert.equal(record.payload.price, 103);
  assert.ok(obs.hasValidObservationChecksum(record));
  assert.ok(obs.isMarketObservationV1(record));
});

test('PM-18: a duplicate observation response does not suppress the tick', async () => {
  const lib = await libPromise;
  const sink = memorySink();
  sink.status = 'duplicate';
  const source = new lib.ProvenancePriceSource({
    inner: new lib.StaticPriceSource({ BTCUSDT: 100 }, () => PM_NOW), sink, now: () => PM_NOW,
  });
  assert.ok(await source.price('BTCUSDT'));
  assert.equal(sink.rows.length, 1);
});

test('PM-19: provenance write failure fails the tick closed — no exit decision is made', async () => {
  const lib = await libPromise;
  const sink = memorySink();
  sink.fail = true;
  const source = new lib.ProvenancePriceSource({
    inner: new lib.StaticPriceSource({ BTCUSDT: 96 }, () => PM_NOW), sink, now: () => PM_NOW,
  });
  const { db, state } = fx.createMemoryLedger();
  const manager = new lib.PaperPositionManager({ db, prices: source, now: () => PM_NOW });
  const proposal = fx.proposal();
  assert.equal((await manager.submitProposal(proposal)).status, 'opened');
  const report = await manager.cycle();
  assert.ok(report.reasons.includes('PRICE_UNAVAILABLE'));
  assert.equal(state.events.length, 0);
  assert.equal((await db.getPosition('PM-1')).status, 'OPEN');
});

test('PM-20: a stale tick is discarded before signing or persistence', async () => {
  const lib = await libPromise;
  const sink = memorySink();
  const source = new lib.ProvenancePriceSource({
    inner: new lib.StaticPriceSource({ BTCUSDT: 96 }, () => PM_NOW - 200000),
    sink, now: () => PM_NOW,
  });
  assert.equal(await source.price('BTCUSDT'), null);
  assert.equal(sink.rows.length, 0);
});

test('PM-21: a signed tick still drives the real partial-exit path end to end', async () => {
  const lib = await libPromise;
  const sink = memorySink();
  const source = new lib.ProvenancePriceSource({
    inner: new lib.StaticPriceSource({ BTCUSDT: 103 }, () => PM_NOW), sink, now: () => PM_NOW,
  });
  const { db, state } = fx.createMemoryLedger();
  const manager = new lib.PaperPositionManager({ db, prices: source, now: () => PM_NOW });
  assert.equal((await manager.submitProposal(fx.proposal())).status, 'opened');
  await manager.cycle();
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].stage, 'TP1');
  assert.equal(sink.rows.length, 1);
  assert.ok(Math.abs(state.account.realized_pnl_usd - state.events[0].net_pnl_usd) < 1e-8);
});
