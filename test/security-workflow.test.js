'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const workflow=fs.readFileSync(require.resolve('../.github/workflows/security.yml'),'utf8');
test('Gitleaks fetches both exact PR refs before diff scanning',()=>{
 assert.match(workflow,/name: Fetch pull request refs for Gitleaks range/);
 assert.match(workflow,/BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
 assert.match(workflow,/HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
 assert.match(workflow,/git fetch --no-tags origin "\$BASE_SHA"/);
 assert.match(workflow,/git fetch --no-tags origin "\$HEAD_SHA"/);
 assert.match(workflow,/refs\\/heads\\/main:refs\\/remotes\\/origin\\/main/);
 assert.match(workflow,/git cat-file -e "\\$\\{BASE_SHA\\}\\^"/);
});
