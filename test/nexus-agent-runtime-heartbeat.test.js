'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync(
  require.resolve('../supabase/functions/nexus-agent-runtime/index.ts'),
  'utf8',
);

test('long-running worker renews only its current fenced lease at a bounded interval', () => {
  const timerStart = source.indexOf('const leaseHeartbeatTimer = setInterval');
  const timerEnd = source.indexOf('const stopLeaseHeartbeat', timerStart);
  assert.ok(timerStart >= 0 && timerEnd > timerStart, 'periodic lease heartbeat must be installed');
  const timer = source.slice(timerStart, timerEnd);
  assert.match(timer, /30_000/, 'heartbeat interval must remain bounded at 30 seconds');
  assert.match(timer, /nexus_heartbeat_task/);
  assert.match(timer, /p_id: task\.id/);
  assert.match(timer, /p_worker: worker/);
  assert.match(timer, /p_fencing_token: task\.fencing_token/);
  assert.match(timer, /p_lease_seconds: 90/);
  assert.match(timer, /leaseHeartbeatLost = true/);
});

test('worker stops and awaits periodic renewal before final fenced task completion', () => {
  const stop = source.indexOf('const stopLeaseHeartbeat');
  const stopCheck = source.indexOf('if (!await stopLeaseHeartbeat())', stop);
  const finalRenewal = source.indexOf('// Final renewal closes the gap');
  const finish = source.indexOf('nexus_finish_task', finalRenewal);
  assert.ok(stop >= 0 && stopCheck > stop && finalRenewal > stopCheck && finish > finalRenewal);
  const stopSection = source.slice(stop, finalRenewal);
  assert.match(stopSection, /clearInterval\\(leaseHeartbeatTimer\\)/);
  assert.match(stopSection, /await leaseHeartbeatPromise/);
  assert.match(stopSection, /if \\(!await stopLeaseHeartbeat\\(\\)\\)/);
  assert.match(stopSection, /task_lease_lost_during_execution/);
});

test('paper-cycle early return also stops heartbeat and rejects a lost lease', () => {
  const paper = source.indexOf('const committedDetail = "paper.cycle:"');
  const paperError = source.indexOf('task_lease_lost_after_effect', paper);
  assert.ok(paper >= 0 && paperError > paper);
  const section = source.slice(paper, paperError + 'task_lease_lost_after_effect'.length);
  assert.match(section, /await stopLeaseHeartbeat\(\)/);
  assert.match(section, /task_lease_lost_after_effect/);
});

test('lease heartbeat does not broaden runtime controls or trading permissions', () => {
  const heartbeatSection = source.slice(
    source.indexOf('const leaseHeartbeatTimer = setInterval'),
    source.indexOf('let succeeded = false;'),
  );
  assert.doesNotMatch(heartbeatSection, /nexus_set_runtime_controls/);
  assert.doesNotMatch(heartbeatSection, /paper_trade\s*[:=]\s*true/);
  assert.doesNotMatch(heartbeatSection, /execute_trade\s*[:=]\s*true/);
  assert.doesNotMatch(heartbeatSection, /withdraw\s*[:=]\s*true/);
});
