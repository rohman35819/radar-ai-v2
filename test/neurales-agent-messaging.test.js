'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
let protocol;
test.before(async () => {
  protocol = await import('../lib/neurales/index.mjs');
});

test('Division result handoff uses an authenticated NEURALESE N1 response envelope', () => {
  const message = protocol.createMessage({
    id: 'handoff-1',
    src: 'division:04',
    dst: 'division:06',
    kind: 'RES',
    op: 'TASK.COMPLETE',
    cid: 'task-correlation-1',
    body: { division_code: '04', status: 'EXECUTED_PROPOSAL', mode: 'OBSERVE_PROPOSE_ONLY' }
  });
  const wire = protocol.encode(message);
  const received = protocol.decode(wire, {
    authenticatedSource: 'division:04',
    expectedDestination: 'division:06'
  });
  assert.equal(received.kind, 'RES');
  assert.equal(received.op, 'TASK.COMPLETE');
  assert.equal(received.body.division_code, '04');
  assert.throws(() => protocol.decode(wire, {
    authenticatedSource: 'division:07',
    expectedDestination: 'division:06'
  }), (error) => error.code === 'SENDER_MISMATCH');
  assert.throws(() => protocol.decode(wire, {
    authenticatedSource: 'division:04',
    expectedDestination: 'division:05'
  }), (error) => error.code === 'DESTINATION_MISMATCH');
});
