'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync(require.resolve('../public/nexus.html'), 'utf8');
const client = fs.readFileSync(require.resolve('../public/nexus.js'), 'utf8');

test('NEXUS preserves the existing owner email/password login and recovery UI', () => {
  assert.ok(html.includes('id="auth-form"'));
  assert.ok(html.includes('type="email"'));
  assert.ok(html.includes('type="password"'));
  assert.ok(html.includes('id="forgot-password"'));
  assert.ok(html.includes('id="recovery-panel"'));
  assert.ok(html.includes('id="chat-panel"'));
});

test('NEXUS restores and refreshes an existing authenticated session without anonymous sign-in', () => {
  assert.ok(client.includes('/auth/v1/token?grant_type=password'));
  assert.ok(client.includes('/auth/v1/token?grant_type=refresh_token'));
  assert.ok(client.includes('/auth/v1/user'));
  assert.ok(client.includes('sessionStorage'));
  assert.doesNotMatch(client, /signInAnonymously|is_anonymous|anonymous:true|localStorage/);
  assert.ok(client.includes('Authorization'));
});

test('NEXUS chat remains scoped to the authenticated Supabase user session', () => {
  assert.ok(client.includes('/functions/v1/nexus-chat'));
  assert.ok(client.includes('session.access_token'));
  assert.ok(client.includes('apikey'));
});
