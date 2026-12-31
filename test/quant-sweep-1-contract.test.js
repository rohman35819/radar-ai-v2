'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('SWEEP-1 pre-registration hash, unchanged gates and NO-GO evidence agree', () => {
  const prereg = read('docs/quant/preregistration-sweep-1-20261231.md');
  const body = prereg.split('**Registration hash (SHA256 of this file before this line):**')[0].trimEnd() + '\n';
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  assert.match(prereg, new RegExp(digest));
  assert.match(prereg, /signalThreshold=0\.65/);
  assert.match(prereg, /riskFilterStrength≥0\.60/);
  const ev = JSON.parse(read('docs/quant/quant-sweep-1-evidence-20261231.json'));
  assert.equal(ev.registration_sha256, digest);
  assert.equal(ev.archives_verified_in_local_cache, 105);
  assert.equal(ev.decisions, 3177);
  assert.equal(ev.alignment_fail, 0);
  assert.equal(ev.no_leak_fail, 0);
  assert.equal(ev.verdict, 'NO-GO');
  assert.equal(ev.gates.alpha, 0.65);
  assert.equal(ev.gates.risk, 0.60);
  assert.ok(ev.splits.oos.expectancy_cost1 < 0);
  assert.ok(ev.splits.train.expectancy_cost1 < 0);
});

test('SWEEP-1 confirm script uses canonical helpers and never mutates production', () => {
  const script = read('scripts/quant-sweep-1-confirm.py');
  assert.match(script, /cs\.fetch_checked\(/);
  assert.match(script, /bk\.fit_logistic\(/);
  assert.match(script, /ALPHA_GATE, RISK_GATE = 0\.65, 0\.60/);
  assert.match(script, /NO-GO/);
  assert.doesNotMatch(script, /service_role|SUPABASE_SERVICE_ROLE_KEY|placeOrder|withdraw\s*\(/);
});
