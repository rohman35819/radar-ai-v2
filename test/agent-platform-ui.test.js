const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('public/agent-platform.html','utf8');
const js = fs.readFileSync('public/agent-platform.js','utf8');
const doc = fs.readFileSync('docs/AGENT_PLATFORM_UI_DATA_CONTRACT.md','utf8');

test('Agent Platform has a separate navigation entry and Live Activity canvas', () => {
  assert.match(html, /Agent Platform/);
  assert.match(html, /id="activity-canvas"/);
  assert.match(html, /id="live-activity"/);
});

test('Live activity uses the sanitized runtime overview endpoint and validates real payloads', () => {
  assert.match(js, /\/api\/agent-platform\/overview/);
  assert.match(js, /function validSnapshot/);
  assert.match(js, /Array\.isArray\(data\.agents\)/);
  assert.match(js, /data\.events/);
});

test('Canvas animation maps actual agents and event relationships; no fake live seed', () => {
  assert.match(js, /requestAnimationFrame/);
  assert.match(js, /const agents = data\?\.agents \|\| \[\]/);
  assert.match(js, /events\.some\(e => e\.agent_id===node\.id\)/);
  assert.match(js, /DEMO — BUKAN DATA LIVE/);
  assert.match(js, /LIVE DATA BELUM TERHUBUNG/);
});

test('UI data contract prohibits credentials, raw prompts and direct public table exposure', () => {
  assert.match(doc, /never expose service-role credentials or worker tokens/i);
  assert.match(doc, /Do not return prompts, model responses, task payloads/i);
  assert.match(doc, /Empty registry means zero agents/i);
});
