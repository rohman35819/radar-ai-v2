'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const html=fs.readFileSync(require.resolve('../public/nexus.html'),'utf8');
const js=fs.readFileSync(require.resolve('../public/nexus.js'),'utf8');
test('NEXUS exposes an account password recovery path',()=>{
 assert.match(html,/id="forgot-password"/);
 assert.match(html,/id="recovery-panel"/);
 assert.match(html,/id="recovery-form"/);
 assert.match(js,/\/auth\/v1\/recover\?redirect_to=/);
 assert.match(js,/get\('type'\)!=='recovery'/);
 assert.match(js,/\/auth\/v1\/user/);
 assert.match(js,/method:'PUT'/);
});
test('NEXUS recovery keeps credentials out of persistent browser storage',()=>{
 assert.match(js,/sessionStorage/);
 assert.match(js,/\/auth\/v1\/signup/);
 assert.match(js,/async function signInAnonymously/);
 assert.match(js,/await showChat\(\)/);
 assert.doesNotMatch(js,/localStorage/);
 assert.match(js,/invalid_credentials/);
 assert.match(js,/Password minimal 8 karakter/);
});
