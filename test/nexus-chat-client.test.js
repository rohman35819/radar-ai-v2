'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const page = fs.readFileSync(require.resolve('../public/nexus.html'), 'utf8');
const client = fs.readFileSync(require.resolve('../public/nexus.js'), 'utf8');

test('NEXUS dashboard reads the canonical answer and conversation fields returned by nexus-chat', () => {
  assert.ok(client.includes('data.answer'));
  assert.ok(client.includes('data.conversation_id'));
  assert.ok(client.includes("action:'list_conversations'"));
  assert.ok(client.includes("action:'history'"));
  assert.ok(client.includes('message,'));
  assert.ok(client.includes('radar-nexus-conversation-v1'));
});

test('NEXUS browser client uses a scoped user JWT and contains no privileged/provider secret', () => {
  assert.ok(client.includes('session.access_token'));
  assert.ok(client.includes('Authorization'));
  assert.doesNotMatch(client, /SUPABASE_SERVICE_ROLE_KEY|sb_secret_|OPENAI_API_KEY|XAI_API_KEY|GEMINI_API_KEY|ANTHROPIC_API_KEY|OPENROUTER_API_KEY/);
});

test('NEXUS does not fabricate replies on failed or malformed API responses', () => {
  assert.ok(client.includes('!response.ok'));
  assert.ok(client.includes("typeof data.answer!=='string'"));
  assert.ok(client.includes('errorText'));
  assert.ok(page.includes('id="chat-panel"'));
});
