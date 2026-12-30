'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');

const read = (p) => fs.readFileSync(require('node:path').join(__dirname, '..', p), 'utf8');

test('CS-RV-1 pre-registration hash, unchanged gates and NO-GO evidence agree', () => {
  const preregPath = 'docs/quant/preregistration-cs-rv-1-20261231.md';
  const prereg = read(preregPath);
  const body = prereg.split('**Registration hash (SHA256 of this file before this line):**')[0].trimEnd() + '\n';
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  assert.match(prereg, new RegExp(digest));
  assert.match(prereg, /signalThreshold=0\.65/);
  assert.match(prereg, /riskFilterStrength≥0\.60/);
  const ev = JSON.parse(read('docs/quant/quant-cs-rv-1-evidence-20261231.json'));
  assert.equal(ev.registration_sha256, digest);
  assert.equal(ev.checksum_verified_archives, 36);
  assert.equal(ev.alignment_fail, 0);
  assert.equal(ev.no_leak_fail, 0);
  assert.equal(ev.verdict, 'NO-GO');
  assert.equal(ev.splits.oos.gate_passing_trades, 0);
  assert.equal(ev.splits.validation.gate_passing_trades, 0);
  assert.equal(ev.splits.train.gate_passing_trades, 0);
  assert.equal(ev.gates.alpha, 0.65);
  assert.equal(ev.gates.risk, 0.60);
});

test('CS-RV-1 screening script verifies checksums and never mutates production', () => {
  const script = read('scripts/quant-cs-rv-1-screen.py');
  assert.match(script, /CHECKSUM_MISMATCH/);
  assert.match(script, /hashlib\.sha256\(body\)/);
  assert.match(script, /NO-GO/);
  assert.match(script, /ALPHA_GATE = 0\.65/);
  assert.match(script, /RISK_GATE = 0\.60/);
  assert.doesNotMatch(script, /service_role|SUPABASE_SERVICE_ROLE_KEY|placeOrder|withdraw\s*\(/);
});
