'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const workflow=fs.readFileSync(require.resolve('../.github/workflows/hostless-deployment-monitor.yml'),'utf8');
test('Hostless deployment monitor records API HTTP failures as UNKNOWN and continues LIVE probes',()=>{
 assert.match(workflow,/api_status=/);
 assert.match(workflow,/Deployment metadata is not verified/);
 assert.match(workflow,/Required key scope/);
 assert.match(workflow,/deployments:read/);
 assert.match(workflow,/BUILD_STARTED/);
 assert.ok(workflow.includes('hostless_app: process.env.HOSTLESS_APP_NAME'));
 assert.doesNotMatch(workflow,/hostless_app: app/);
 assert.match(workflow,/Independent LIVE readiness and snapshot checks continue/);
 assert.doesNotMatch(workflow,/curl --fail --silent --show-error --retry 2/);
});
