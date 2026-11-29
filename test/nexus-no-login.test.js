'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync(require.resolve('../public/nexus.html'), 'utf8');
const client = fs.readFileSync(require.resolve('../public/nexus.js'), 'utf8');

test('NEXUS preserves the existing owner email/password login and recovery UI', () => {
  assert.match(html, /id="auth-form"/);
  assert.match(html, /type="email"/);
  assert.match(html, /type="password"/);
  assert.match(html, /id="forgot-password"/);
  assert.match(html, /id="recovery-panel"/);
  assert.match(html, /id="chat-panel"/);
});

test('NEXUS restores and refreshes an existing authenticated session without anonymous sign-in', () => {
  assert.match(client, /auth\\/v1\\/token\\?grant_type=password/);
  assert.match(client, /auth\\/v1\\/token\\?grant_type=refresh_token/);
  assert.match(client, /auth\\/v1\\/user/);
  assert.match(client, /sessionStorage/);
  assert.doesNotMatch(client, /signInAnonymously|is_anonymous|anonymous:true|localStorage/);
  assert.match(client, /Authorization/);
});

test('NEXUS chat remains scoped to the authenticated Supabase user session', () => {
  assert.match(client, /functions\\/v1\\/nexus-chat/);
  assert.match(client, /session\\.access_token/);
  assert.match(client, /apikey/);
});
