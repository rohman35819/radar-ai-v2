import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../public/nexus.html', import.meta.url), 'utf8');
const client = await readFile(new URL('../public/nexus.js', import.meta.url), 'utf8');

test('NEXUS opens without an email/password login form', () => {
  assert.doesNotMatch(html, /type=["']password["']|type=["']email["']|id=["']login["']|id=["']signup["']/i);
  assert.match(html, /Menyiapkan NEXUS/);
  assert.match(html, /id=["']chat["']/);
});

test('NEXUS creates a persistent anonymous session instead of disabling JWT auth', () => {
  assert.match(client, /signInAnonymously\(\)/);
  assert.match(client, /persistSession:\s*true/);
  assert.match(client, /autoRefreshToken:\s*true/);
  assert.match(client, /Authorization['"]?\s*:\s*['"]Bearer /);
  assert.doesNotMatch(client, /auth\.signOut\(/);
});

test('NEXUS chat remains scoped to a Supabase user session', () => {
  assert.match(client, /functions\/v1\/nexus-chat/);
  assert.match(client, /session\.access_token/);
  assert.match(client, /apikey/);
});
