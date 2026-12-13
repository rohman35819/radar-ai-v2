'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./protection-fixtures.mjs');

/** In-process model of the additive SQL RPCs; no PostgreSQL or network needed. */
function fakeExecutor(options = {}) {
  const rows = new Map();
  const intents = new Map();
  const audit = [];
  const dead = [];
  let clock = fx.NOW_MS;
  const exec = {
    rows, intents, audit, dead,
    clock: () => clock,
    advance: (ms) => { clock += ms; },
    failSave: options.failSave ?? false,
    async query(text, params) {
      if (text.includes('load_checkpoint')) {
        const row = rows.get(params[0]);
        return [{ checkpoint: row ? { state: row.json, revision: row.revision } : null }];
      }
      if (text.includes('initialize_state')) {
        const [key, json] = params;
        if (rows.has(key)) return [{ ok: false }];
        rows.set(key, { json: String(json), revision: 0, owner: null, expires: 0, token: 0 });
        return [{ ok: true }];
      }
      if (text.includes('save_state')) {
        if (exec.failSave) throw new Error('DB_UNAVAILABLE');
        const [key, json, expected, worker, token] = params;
        const row = rows.get(key);
        if (worker !== undefined || token !== undefined) {
          if (worker === undefined || token === undefined || !row || row.owner !== worker
            || row.token !== Number(token) || row.expires <= clock) return [{ revision: null }];
        }
        if (!row || row.revision !== Number(expected)) return [{ revision: null }];
        row.json = String(json);
        row.revision += 1;
        return [{ revision: row.revision }];
      }
      if (text.includes('claim_position')) {
        const [key, worker, seconds] = params;
        const row = rows.get(key);
        if (!row) return [{ fencing_token: null }];
        if (row.owner && row.expires > clock && row.owner !== worker) return [{ fencing_token: null }];
        row.owner = worker;
        row.expires = clock + Number(seconds) * 1000;
        row.token += 1;
        return [{ fencing_token: row.token }];
      }
      if (text.includes('heartbeat_position')) {
        const [key, worker, token, seconds] = params;
        const row = rows.get(key);
        if (!row || row.owner !== worker || row.token !== Number(token) || row.expires <= clock) {
          return [{ ok: false }];
        }
        row.expires = clock + Number(seconds) * 1000;
        return [{ ok: true }];
      }
      if (text.includes('release_position')) {
        const [key, worker, token] = params;
        const row = rows.get(key);
        if (!row || row.owner !== worker || row.token !== Number(token)) return [{ ok: false }];
        row.owner = null;
        row.expires = 0;
        return [{ ok: true }];
      }
      if (text.includes('mark_idempotency')) {
        const [key, id, generation, role, status, ack] = params;
        if (intents.has(id)) return [{ ok: false }];
        intents.set(id, { key, generation, role, status, ack });
        return [{ ok: true }];
      }
      if (text.includes('append_audit')) {
        audit.push(params);
        return [{ ok: true }];
      }
      if (text.includes('dead_letter')) {
        dead.push(params);
        return [{ ok: true }];
      }
      throw new Error(`UNSUPPORTED_RPC: ${text}`);
    },
  };
  return exec;
}

async function seededStore(t) {
  const lib = await fx.load();
  const base = await fx.setup();
  await base.engine.install(base.policy);
  const record = base.engine.getState();
  const key = base.policy.symbol + '|' + base.policy.side + '|' + base.policy.position_mode;
  const executor = fakeExecutor();
  const store = new lib.SqlProtectionStore(executor);
  assert.equal(await store.initialize(key, record), true);
  t.after(() => {});
  return { lib, base, record, key, executor, store };
}

test('DUR-01: checkpoint load, ordered CAS writes and stale-revision rejection', async (t) => {
  const { lib, key, executor, store, record } = await seededStore(t);
  const loaded = await store.load(key);
  assert.equal(loaded.position_key, key);
  assert.equal(executor.rows.get(key).revision, 0);

  const next = { ...record, consecutive_failures: 1 };
  store.write(key, JSON.stringify(next));
  store.write(key, JSON.stringify({ ...next, consecutive_failures: 2 }));
  assert.equal(store.pending_writes, 2);
  await store.flush();
  assert.equal(store.pending_writes, 0);
  assert.equal(executor.rows.get(key).revision, 2);

  const stale = await executor.query(
    'SELECT radar_protection.save_state($1, $2::jsonb, $3)', [key, JSON.stringify(next), 0]);
  assert.equal(stale[0].revision, null);
  assert.equal(executor.rows.get(key).revision, 2, 'stale write must not change authoritative state');
  assert.equal(typeof lib.SqlProtectionStore, 'function');
});

test('DUR-02: only the lease holder may write; fencing token rotates on takeover', async () => {
  const lib = await fx.load();
  const key = 'BTCUSDT|LONG|one-way';
  const record = (await fx.setup()).engine.getState();
  const executor = fakeExecutor();
  await executor.query('SELECT radar_protection.initialize_state($1,$2::jsonb)', [key, JSON.stringify(record)]);
  const a = new lib.SqlProtectionStore(executor);
  const b = new lib.SqlProtectionStore(executor);
  const grantA = await a.claim(key, 'worker-a', 60, fx.NOW_MS);
  assert.ok(grantA && grantA.token >= 1);
  assert.equal(await b.claim(key, 'worker-b', 60, fx.NOW_MS), null);
  assert.equal(await b.heartbeat(key, 'worker-b', 1, 60), false);
  assert.equal(await a.heartbeat(key, 'worker-a', grantA.token, 60), true);

  executor.advance(61000);
  const grantB = await b.claim(key, 'worker-b', 60, fx.NOW_MS + 61000);
  assert.ok(grantB && grantB.token > grantA.token);
  assert.equal(await a.heartbeat(key, 'worker-a', grantA.token, 60), false);
  assert.equal(await a.release(key, 'worker-a', grantA.token), false);
  assert.equal(await b.release(key, 'worker-b', grantB.token), true);
});

test('DUR-03: first ack wins, audit is bound to position key and errors are scrubbed', async () => {
  const lib = await fx.load();
  const key = 'BTCUSDT|SHORT|hedge';
  const executor = fakeExecutor();
  const store = new lib.SqlProtectionStore(executor);
  assert.equal(await store.markIdempotency(key, 'CID-1', 0, 'stop_loss', 'completed',
    { api_key: 'LEAK', status: 'accepted' }), true);
  assert.equal(await store.markIdempotency(key, 'CID-1', 1, 'stop_loss', 'failed', {}), false);
  assert.equal(executor.intents.get('CID-1').status, 'completed');
  assert.equal(JSON.stringify(executor.intents.get('CID-1')).includes('LEAK'), false);

  const event = { event_id: 'evt-1', at: fx.iso(), actor: 'watchdog',
    state_from: 'FIXED_PROTECTED', state_to: 'RUNNER_ARMING', policy_id: 'POL-1',
    request_id: 'req-1', action: 'ratchet', decision: 'accepted', reasons: ['OK'],
    evidence: null, provenance_ref: 'Bearer LEAK_TOKEN fixture://issue-260', redacted: true };
  assert.equal(await store.appendAudit(key, event), true);
  assert.equal(executor.audit[0][1], key, 'audit row must reference the position, not the event id');
  assert.equal(executor.audit[0][12].includes('LEAK_TOKEN'), false);
  await assert.rejects(() => store.appendAudit(key, { ...event, redacted: false }), /AUDIT_NOT_REDACTED/);

  await store.deadLetter(key, 'ACK_TIMEOUT', 'x-mbx-apikey: LEAK_HEADER', null);
  assert.equal(executor.dead[0][2].includes('LEAK_HEADER'), false);
});

test('DUR-04: leased worker reconciles under a valid lease and stops after takeover', async (t) => {
  const { lib, base, key, executor, store, record } = await seededStore(t);
  assert.equal(await store.load(key) !== null, true);
  const worker = new lib.LeasedProtectionWorker({ store, adapter: base.adapter,
    filters: base.filters, policy: base.policy, key, worker_id: 'worker-a',
    lease_seconds: 60, now: () => fx.NOW_MS, sleep: async () => {} });
  const grant = await worker.start();
  assert.equal(grant.token, executor.rows.get(key).token);
  const result = await worker.tickOnce();
  assert.equal(result.ok, true, result.reasons.join(';'));
  assert.equal(executor.rows.get(key).revision >= 1, true);
  assert.equal(worker.status().leased, true);

  const rival = new lib.SqlProtectionStore(executor);
  executor.advance(61000);
  const takeover = await rival.claim(key, 'worker-b', 60, fx.NOW_MS + 61000);
  assert.ok(takeover);
  const blocked = await worker.tickOnce();
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.includes('LEASE_LOST'));
  assert.equal(worker.status().leased, false);
  assert.equal(await rival.release(key, 'worker-b', takeover.token), true);
});

test('DUR-05: failed flush dead-letters and halts instead of retrying stale state', async (t) => {
  const { lib, base, key, executor, store } = await seededStore(t);
  executor.failSave = true;
  const worker = new lib.LeasedProtectionWorker({ store, adapter: base.adapter,
    filters: base.filters, policy: base.policy, key, worker_id: 'worker-a',
    lease_seconds: 60, now: () => fx.NOW_MS, sleep: async () => {} });
  await worker.start();
  const result = await worker.tickOnce();
  assert.equal(result.ok, false);
  assert.equal(worker.status().leased, false);
  assert.ok(executor.dead.some((entry) => entry[0] === key && entry[1] === 'TICK_FAILED'));
  assert.equal(executor.rows.get(key).owner, null, 'halt must release the lease');
});

test('DUR-06: native trailing guards and venue semantics remain fail-closed', async () => {
  const lib = await fx.load();
  assert.equal(lib.BINANCE_FUTURES_TESTNET.native_trailing_stop, true);
  assert.equal(lib.BINANCE_FUTURES_TESTNET.oco_or_bracket, 'not_supported');
  assert.equal(lib.BINANCE_FUTURES_TESTNET.amend_in_place, 'limit_only');
  assert.throws(() => new lib.LeasedProtectionWorker({ store: {}, adapter: {}, filters: {},
    policy: null, key: 'x', worker_id: 'w', lease_seconds: 14 }), /LEASE_SECONDS_OUT_OF_RANGE/);
});

test('DUR-07: stale worker and rotated fencing token cannot write state', async () => {
  const lib = await fx.load();
  const key = 'BTCUSDT|LONG|one-way';
  const record = (await fx.setup()).engine.getState();
  const executor = fakeExecutor();
  await executor.query('SELECT radar_protection.initialize_state($1,$2::jsonb)',
    [key, JSON.stringify(record)]);
  const stale = new lib.SqlProtectionStore(executor);
  const next = new lib.SqlProtectionStore(executor);
  await stale.load(key);
  assert.ok(await stale.claim(key, 'worker-a', 60, fx.NOW_MS));

  const protectedState = { ...record, kill_switch: true };
  stale.write(key, JSON.stringify(protectedState));
  await stale.flush();
  assert.equal(executor.rows.get(key).revision, 1);

  executor.advance(61000);
  assert.ok(await next.claim(key, 'worker-b', 60, executor.clock()));
  stale.write(key, JSON.stringify({ ...record, kill_switch: false }));
  await assert.rejects(stale.flush(), /CAS_REVISION_CONFLICT/);
  const authoritative = (await executor.query(
    'SELECT radar_protection.load_checkpoint($1) AS checkpoint', [key]))[0].checkpoint;
  assert.equal(JSON.parse(authoritative.state).kill_switch, true, 'new owner state must remain intact');
  assert.equal(executor.rows.get(key).revision, 1);
});

test('DUR-08: revision-0 checkpoint survives a crash before the first flush', async () => {
  const lib = await fx.load();
  const key = 'BTCUSDT|LONG|one-way';
  const record = (await fx.setup()).engine.getState();
  const executor = fakeExecutor();
  const before = new lib.SqlProtectionStore(executor);
  assert.equal(await before.initialize(key, record), true);
  before.write(key, JSON.stringify({ ...record, consecutive_failures: 1 }));
  // No flush: simulate a process crash with one queued, unpersisted write.

  const restarted = new lib.SqlProtectionStore(executor);
  const loaded = await restarted.load(key);
  assert.equal(loaded.position_key, key);
  assert.equal(executor.rows.get(key).revision, 0, 'initialize must not be repeated after restart');
  restarted.write(key, JSON.stringify({ ...loaded, consecutive_failures: 2 }));
  await restarted.flush();
  assert.equal(executor.rows.get(key).revision, 1, 'first write after restart must persist');
  const checkpoint = (await executor.query(
    'SELECT radar_protection.load_checkpoint($1) AS checkpoint', [key]))[0].checkpoint;
  assert.equal(JSON.parse(checkpoint.state).consecutive_failures, 2);
});

test('DUR-09: leased worker bootstraps an SQL checkpoint before claiming its lease', async () => {
  const lib = await fx.load();
  const base = await fx.setup();
  const key = 'BTCUSDT|LONG|one-way';
  const executor = fakeExecutor();
  const store = new lib.SqlProtectionStore(executor);
  const worker = new lib.LeasedProtectionWorker({ store, adapter: base.adapter, filters: base.filters,
    policy: base.policy, key, worker_id: 'worker-a', lease_seconds: 60,
    now: () => fx.NOW_MS, sleep: async () => {} });
  const grant = await worker.start();
  assert.ok(grant && grant.token >= 1);
  assert.ok(executor.rows.has(key), 'checkpoint must exist before claim');
  assert.equal(executor.rows.get(key).revision, 0);
});


test('DUR-10: queued write from an expired lease cannot downgrade to unfenced CAS', async () => {
  const lib = await fx.load();
  const key = 'BTCUSDT|LONG|one-way';
  const record = (await fx.setup()).engine.getState();
  const executor = fakeExecutor();
  await executor.query('SELECT radar_protection.initialize_state($1,$2::jsonb)',
    [key, JSON.stringify(record)]);
  const stale = new lib.SqlProtectionStore(executor);
  await stale.load(key);
  const grant = await stale.claim(key, 'worker-a', 60, fx.NOW_MS);
  assert.ok(grant);

  stale.write(key, JSON.stringify({ ...record, kill_switch: true }));
  executor.advance(61000);
  assert.equal(await stale.heartbeat(key, 'worker-a', grant.token, 60), false);
  await assert.rejects(stale.flush(), /LEASE_FENCE_REQUIRED/);

  assert.equal(executor.rows.get(key).revision, 0,
    'expired worker must not persist through the legacy CAS-only path');
  assert.equal(JSON.parse(executor.rows.get(key).json).kill_switch, record.kill_switch,
    'authoritative checkpoint must remain unchanged');
});

test('DUR-11: a worker that failed to claim cannot downgrade to unfenced CAS', async () => {
  const lib = await fx.load();
  const key = 'BTCUSDT|LONG|one-way';
  const record = (await fx.setup()).engine.getState();
  const executor = fakeExecutor();
  await executor.query('SELECT radar_protection.initialize_state($1,$2::jsonb)',
    [key, JSON.stringify(record)]);

  const owner = new lib.SqlProtectionStore(executor);
  await owner.load(key);
  assert.ok(await owner.claim(key, 'owner', 60, fx.NOW_MS));

  const rival = new lib.SqlProtectionStore(executor);
  await rival.load(key);
  assert.equal(await rival.claim(key, 'rival', 60, fx.NOW_MS), null,
    'a live lease must reject the rival claim');
  rival.write(key, JSON.stringify({ ...record, kill_switch: false }));
  await assert.rejects(rival.flush(), /LEASE_FENCE_REQUIRED/);
  assert.equal(executor.rows.get(key).revision, 0,
    'a non-owner must never persist through the legacy CAS-only path');
  assert.equal(JSON.parse(executor.rows.get(key).json).kill_switch, record.kill_switch,
    'the live owner checkpoint must remain intact');
});

test('DUR-12: save_state re-validates the fence inside the atomic UPDATE', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations',
    '004_protection_durable_state.sql'), 'utf8');
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION radar_protection.save_state(');
  const end = sql.indexOf('CREATE OR REPLACE FUNCTION radar_protection.claim_position(', start);
  assert.ok(start >= 0 && end > start, 'save_state function must be present');
  const body = sql.slice(start, end);
  const update = body.slice(body.indexOf('UPDATE radar_protection.positions'));
  const where = update.slice(update.indexOf('WHERE position_key'));
  assert.match(where, /lease_owner = p_worker/, 'owner must be re-checked in the UPDATE');
  assert.match(where, /fencing_token = p_fencing_token/, 'token must be re-checked in the UPDATE');
  assert.match(where, /lease_expires_at > now\(\)/, 'expiry must be re-checked in the UPDATE');
  assert.match(where, /p_worker IS NULL/, 'legacy three-argument callers keep CAS-only semantics');
});
