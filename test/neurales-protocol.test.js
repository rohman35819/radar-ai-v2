'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
let protocol;
test.before(async () => {
  protocol = await import('../lib/neurales/index.mjs');
});


function sample(overrides = {}) {
  return protocol.createMessage({
    id: 'msg-1', ts: '2026-12-21T00:00:00.000Z',
    src: 'nexus', dst: 'quant-agent', kind: 'REQ',
    op: 'SYS.STATUS', cid: 'corr-1', ttl_ms: 5000,
    body: { scope: 'health' }, ...overrides
  });
}

function code(expected, fn) {
  assert.throws(fn, (error) => error instanceof protocol.NeuralesError && error.code === expected);
}

test('NEURALESE N1 envelope encodes and decodes as compact JSON', () => {
  const message = sample();
  const encoded = protocol.encode(message);
  assert.equal(encoded.includes('\n'), false);
  assert.deepEqual(protocol.decode(encoded), message);
  assert.equal(message.v, protocol.VERSION);
});

test('createMessage supplies protocol version, correlation and empty body defaults', () => {
  const message = protocol.createMessage({
    id: 'm2', src: 'nexus', dst: 'agent', kind: 'EVT', op: 'SYS.PING'
  });
  assert.equal(message.v, 'N1');
  assert.equal(message.cid, 'm2');
  assert.deepEqual(message.body, {});
  assert.doesNotThrow(() => protocol.validateEnvelope(message));
});

test('rejects unsupported versions, missing fields, unknown keys and operations', () => {
  const wrongVersion = sample(); wrongVersion.v = 'N2';
  code('UNSUPPORTED_VERSION', () => protocol.validateEnvelope(wrongVersion));
  const missing = sample(); delete missing.cid;
  code('MISSING_FIELD', () => protocol.validateEnvelope(missing));
  code('UNKNOWN_FIELD', () => protocol.validateEnvelope({ ...sample(), secret: 'nope' }));
  code('UNKNOWN_OPERATION', () => protocol.validateEnvelope(sample({ op: 'ORDER.PLACE' })));
});

test('rejects invalid kinds, timestamps and non-object bodies', () => {
  code('INVALID_KIND', () => protocol.validateEnvelope(sample({ kind: 'SEND' })));
  code('INVALID_TIMESTAMP', () => protocol.validateEnvelope(sample({ ts: 'yesterday' })));
  code('INVALID_BODY', () => protocol.validateEnvelope(sample({ body: [] })));
});

test('enforces payload limits and malformed JSON handling', () => {
  code('PAYLOAD_TOO_LARGE', () => protocol.encode(sample(), { maxBytes: 10 }));
  code('PAYLOAD_TOO_LARGE', () => protocol.decode(JSON.stringify(sample()), { maxBytes: 10 }));
  code('INVALID_JSON', () => protocol.decode('{'));
});

test('enforces transport identity, destination and TTL without trusting src', () => {
  const message = sample();
  code('SENDER_MISMATCH', () => protocol.decode(JSON.stringify(message), { authenticatedSource: 'other-agent' }));
  code('DESTINATION_MISMATCH', () => protocol.decode(JSON.stringify(message), { expectedDestination: 'other-agent' }));
  code('MESSAGE_EXPIRED', () => protocol.decode(JSON.stringify(message), { nowMs: Date.parse(message.ts) + 6000 }));
  assert.doesNotThrow(() => protocol.decode(JSON.stringify(message), {
    authenticatedSource: 'nexus', expectedDestination: 'quant-agent',
    nowMs: Date.parse(message.ts) + 1000
  }));
});

test('rejects invalid TTL, sequence and empty authorization references', () => {
  code('INVALID_TTL', () => protocol.validateEnvelope(sample({ ttl_ms: 0 })));
  code('INVALID_SEQUENCE', () => protocol.validateEnvelope(sample({ seq: -1 })));
  const emptyAuthz = sample({ authz: '' });
  code('INVALID_FIELD', () => protocol.validateEnvelope(emptyAuthz));
});
