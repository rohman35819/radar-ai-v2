'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const workflow=fs.readFileSync(require.resolve('../.github/workflows/security.yml'),'utf8');
test('Gitleaks fetches exact PR refs and their base ancestry before diff scanning',()=>{
 assert.ok(workflow.includes('name: Fetch pull request refs for Gitleaks range'));
 assert.ok(workflow.includes('BASE_SHA: ${{ github.event.pull_request.base.sha }}'));
 assert.ok(workflow.includes('HEAD_SHA: ${{ github.event.pull_request.head.sha }}'));
 assert.ok(workflow.includes('git fetch --no-tags origin "$BASE_SHA"'));
 assert.ok(workflow.includes('git fetch --no-tags origin "$HEAD_SHA"'));
 assert.ok(workflow.includes('refs/heads/main:refs/remotes/origin/main'));
 assert.ok(workflow.includes('git cat-file -e "${BASE_SHA}^"'));
});
