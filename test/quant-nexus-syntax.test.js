'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process');
test('NEXUS Quant browser bridge has valid JavaScript syntax',()=>{
 const file=path.join(__dirname,'../public/quant-nexus.js');
 const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||'quant-nexus.js syntax check failed');
});
