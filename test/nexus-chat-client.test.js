'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const page = fs.readFileSync(require.resolve('../public/nexus.html'), 'utf8');
const client = fs.readFileSync(require.resolve('../public/nexus.js'), 'utf8');

test('NEXUS dashboard reads the canonical answer and conversation fields returned by nexus-chat', () => {
  assert.match(client, /result\.answer/);
  assert.match(client, /result\.conversation_id/);
  assert.match(client, /action: 'list_conversations'/);
  assert.match(client, /action: 'history'/);
  assert.match(client, /message,/);
  assert.match(client, /nexus-conversation-id/);
});

test('NEXUS browser client uses a scoped user JWT and contains no privileged/provider secret', () => {
  assert.match(client, /session\.access_token/);
  assert.match(client, /Authorization/);
  assert.doesNotMatch(client, /SUPABASE_SERVICE_ROLE_KEY|sb_secret_|OPENAI_API_KEY|XAI_API_KEY|GEMINI_API_KEY|ANTHROPIC_API_KEY|OPENROUTER_API_KEY/);
});

test('NEXUS does not fabricate replies on failed or malformed API responses', () => {
  assert.match(client, /if \(!response\.ok\)/);
  assert.match(client, /typeof result\.answer !== 'string'/);
  assert.match(client, /error\.payload = body/);
  assert.match(page, /id="chat"/);
});
