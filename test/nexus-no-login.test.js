'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync(require.resolve('../public/nexus.html'), 'utf8');
const client = fs.readFileSync(require.resolve('../public/nexus.js'), 'utf8');

test('NEXUS opens without an email/password login form', () => {
  assert.doesNotMatch(html, /type=["']password["']|type=["']email["']|id=["']login["']|id=["']signup["']/i);
  assert.match(html, /Menyiapkan NEXUS/);
  assert.match(html, /id=["']chat["']/);
});

test('NEXUS creates a persistent anonymous session instead of disabling JWT auth', () => {
  assert.match(client, /authRequest\('signup',\s*\{\s*data:\s*\{\s*app:\s*'radar-nexus'\s*\}\s*\}\)/);
  assert.match(client, /localStorage\.setItem\(SESSION_KEY,\s*JSON\.stringify\(value\)\)/);
  assert.match(client, /authRequest\('token\?grant_type=refresh_token'/);
  assert.match(client, /Authorization['"]?\s*:\s*['"]Bearer /);
  assert.doesNotMatch(client, /auth\.signOut\(/);
});

test('NEXUS chat remains scoped to a Supabase user session', () => {
  assert.match(client, /functions\/v1\/nexus-chat/);
  assert.match(client, /session\.access_token/);
  assert.match(client, /apikey/);
});
