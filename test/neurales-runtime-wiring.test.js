'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const chatSource = fs.readFileSync(path.join(root, 'supabase/functions/nexus-chat/index.ts'), 'utf8');
const runtimeSource = fs.readFileSync(path.join(root, 'supabase/functions/nexus-agent-runtime/index.ts'), 'utf8');

test('NEXUS quant requests are encoded into the existing Division 04 queue input', () => {
  assert.match(chatSource, /dst:"division:04",kind:"REQ",op:"TASK\.SUBMIT"/);
  assert.match(chatSource, /p_input_ref:encodeNeurales\(envelope\)/);
  assert.match(chatSource, /ttl_ms:900000/);
});

test('N1 decoder is in quant.analyze branch and does not alter system healthcheck', () => {
  const healthStart = runtimeSource.indexOf('if (task.task_type === "system.healthcheck")');
  const knowledgeStart = runtimeSource.indexOf('} else if (task.task_type === "knowledge.ingest")');
  const quantStart = runtimeSource.indexOf('} else if (task.task_type === "quant.analyze")');
  assert.ok(healthStart >= 0 && knowledgeStart > healthStart && quantStart > knowledgeStart);
  const healthBranch = runtimeSource.slice(healthStart, knowledgeStart);
  const quantBranch = runtimeSource.slice(quantStart);
  assert.doesNotMatch(healthBranch, /decodeNeurales/);
  assert.match(quantBranch, /decodeNeurales/);
  assert.match(quantBranch, /expectedDestination: "division:04"/);
});
