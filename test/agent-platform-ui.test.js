'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('Agent Platform page loads its external canvas assets', () => {
  const html = fs.readFileSync(path.join(root, 'public/agents.html'), 'utf8');
  assert.match(html, /id="agent-network-canvas"/);
  assert.match(html, /href="\/agents\.css\?v=/);
  assert.match(html, /src="\/agents\.js\?v=/);
  assert.match(html, /Live Activity Feed/);
});

test('Canvas renderer consumes registry and audit events, without demo activity', () => {
  const js = fs.readFileSync(path.join(root, 'public/agents.js'), 'utf8');
  assert.match(js, /const API = '\/api\/agent-platform\/snapshot'/);
  assert.match(js, /safeArray\(snapshot\.agents\)/);
  assert.match(js, /safeArray\(snapshot\.events\)/);
  assert.match(js, /requestAnimationFrame/);
  assert.match(js, /EVENT_WINDOW_MS/);
  assert.match(js, /Tampilan tidak menggunakan data simulasi/);
  assert.doesNotMatch(js, /mockAgents|demoEvents|fakeActivity/);
});

test('Agent Platform UI does not expose task payloads or mutate runtime controls', () => {
  const js = fs.readFileSync(path.join(root, 'public/agents.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public/agents.html'), 'utf8');
  assert.doesNotMatch(js, /input_payload|result_payload|service_role|SUPABASE_SECRET_KEY/);
  assert.doesNotMatch(html, /type="password"|admin-token|kill-switch-toggle|pause-toggle/);
});
