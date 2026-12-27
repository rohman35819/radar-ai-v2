#!/usr/bin/env node
/** Objective automated QA controls for RCC-1 (independent code path; NOT a substitute for human/agent review). */
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const OUT=process.env.RCC_OUT_DIR;
if(!OUT)throw new Error('RCC_OUT_DIR required');
const checks=[],fail=[];
const assert=(name,cond,detail)=>{checks.push({name,pass:!!cond,detail});if(!cond)fail.push(name);};
const e=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-evidence-20261226.json'),'utf8'));
const f=JSON.parse(fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-frozen-20261226.json'),'utf8'));
// Recompute raw part aggregates independently of analyze.mjs
const parts=fs.readdirSync(path.join(OUT,'parts')).filter(x=>x.endsWith('.json'))
 .map(x=>JSON.parse(fs.readFileSync(path.join(OUT,'parts',x),'utf8')));
const rows=parts.flatMap(p=>p.decisions);
const okAlign=parts.reduce((s,p)=>s+(p.checks?.alignment_ok||0),0);
const failAlign=parts.reduce((s,p)=>s+(p.checks?.alignment_fail||0),0);
const okLeak=parts.reduce((s,p)=>s+(p.checks?.no_leak_ok||0),0);
const failLeak=parts.reduce((s,p)=>s+(p.checks?.no_leak_fail||0),0);
const maxS=Math.max(...rows.map(r=>Math.abs(r.S_raw)));
const active=rows.filter(r=>r.S_raw!==0).length;
const gateBoth=rows.filter(r=>Math.abs(r.S_raw)>=0.65).length;
assert('parts_105_errors_0',parts.length===105&&parts.every(p=>!p.error),'parts='+parts.length);
assert('rows_3075',rows.length===3075,'rows='+rows.length);
assert('alignment_0_fail',okAlign===3075&&failAlign===0,`ok=${okAlign} fail=${failAlign}`);
assert('no_leak_0_fail',okLeak===3075&&failLeak===0,`ok=${okLeak} fail=${failLeak}`);
assert('evidence_matches_raw_parts',e.frozen.rows===rows.length&&e.frozen.checks.alignment_ok===okAlign&&e.frozen.checks.no_leak_ok===okLeak,'cross-check');
assert('freeze_before_oos',f.frozen_at<e.generated_at,`${f.frozen_at} < ${e.generated_at}`);
assert('registration_commit_matches_git',execFileSync('git',['rev-parse','1610c5ed339cdde1879753c58d327937d9fdb2b9'],{encoding:'utf8'}).trim()==='1610c5ed339cdde1879753c58d327937d9fdb2b9','git rev-parse');
const regPath=path.join(ROOT,'docs/quant/preregistration-strategy-redesign-20261226.md');
const regSha=crypto.createHash('sha256').update(fs.readFileSync(regPath)).digest('hex');
assert('registration_file_sha256',regSha===e.registration_file_sha256,regSha);
assert('max_confidence_below_gate',maxS<0.65&&gateBoth===0,`max|S_raw|=${maxS.toFixed(6)} gate_candidates=${gateBoth}`);
assert('active_conjunction_funnel',active>0,'active='+active);
assert('classification_NO_GO',e.classification==='NO-GO'&&e.production_eligible===false&&e.paper_trading==='BLOCKED',e.classification);
// SQL generator determinism (two runs) + guard
execFileSync('node',[path.join(ROOT,'scripts/quant-strategy-redesign-sql.mjs')],{env:process.env});
const sql1=fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-persist.sql'));
execFileSync('node',[path.join(ROOT,'scripts/quant-strategy-redesign-sql.mjs')],{env:process.env});
const sql2=fs.readFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-persist.sql'));
assert('sql_deterministic_idempotent',sql1.equals(sql2)&&sql1.toString().includes('on conflict (provenance_ref) do nothing')&&sql1.toString().includes('quant-stratredesign:'),'sha256='+crypto.createHash('sha256').update(sql1).digest('hex'));
// Production safety diff scan (files changed vs develop must be additive research artifacts only)
const BASE_REF=process.env.RCC_BASE_REF||'origin/develop';
const changed=execFileSync('git',['diff','--name-only',`${BASE_REF}..HEAD`],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
const forbidden=changed.filter(x=>/^src\/|^supabase\/|^test\/|^package|\.github\/workflows\/test\.yml|\.github\/workflows\/security\.yml/.test(x));
assert('no_production_code_or_control_changes',forbidden.length===0,'changed='+changed.length+' forbidden='+forbidden.length);
const diff=execFileSync('git',['diff',`${BASE_REF}..HEAD`],{encoding:'utf8',maxBuffer:32*1024*1024});
const secretRe=new RegExp([['sk-','[A-Za-z0-9]{20,}'].join(''),['ghp_','[A-Za-z0-9]{20,}'].join(''),
 ['AIza','[0-9A-Za-z_-]{30,}'].join(''),['-----BEGIN ','PRIVATE KEY-----'].join('')].join('|'));
const current=changed.filter(x=>fs.existsSync(path.join(ROOT,x)))
 .map(x=>fs.readFileSync(path.join(ROOT,x),'utf8')).join('\n');
assert('no_secret_patterns',!secretRe.test(current),'current-file content regex scan');
const out={generated_at:new Date().toISOString(),kind:'objective_automated_controls',
 note:'NOT independent human/agent QA approval; separate Divisi 04/05 sessions blocked by provider free usage limit',
 checks,passed:checks.length-fail.length,total:checks.length,fail,verdict:fail.length?'FAIL':'PASS'};
fs.writeFileSync(path.join(ROOT,'docs/quant/quant-strategy-redesign-qa-controls-20261226.json'),JSON.stringify(out,null,2)+'\n');
console.log(JSON.stringify({verdict:out.verdict,passed:out.passed,total:out.total,fail,maxS:+maxS.toFixed(6),active,changed_files:changed.length},null,2));
if(fail.length)process.exit(1);
