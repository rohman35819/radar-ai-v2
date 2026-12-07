'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('evaluation rubric derives a bounded verdict from persisted execution status', async () => {
  const { buildTaskEvaluation, EVALUATOR_ID, RUBRIC_VERSION } = await import(
    '../supabase/functions/nexus-agent-runtime/task-evaluation.mjs'
  );
  const executed = buildTaskEvaluation({
    status: 'EXECUTED_PROPOSAL',
    findings: Array(20).fill({ code: 'X' }),
    evidence: Array(20).fill({ source: 'x' }),
    blockers: [],
  });
  assert.equal(executed.verdict, 'pass');
  assert.equal(executed.evaluator, EVALUATOR_ID);
  assert.equal(executed.rubric_version, RUBRIC_VERSION);
  assert.equal(executed.score.observation_coverage, 1);
  assert.equal(executed.score.evidence_coverage, 1);
  assert.equal(executed.score.blocker_free, 1);

  assert.equal(buildTaskEvaluation({ status: 'INSUFFICIENT_DATA', blockers: ['NO_DATA'] }).verdict, 'inconclusive');
  assert.equal(buildTaskEvaluation({ status: 'EXECUTION_FAILED' }).verdict, 'fail');
  assert.deepEqual(Object.keys(buildTaskEvaluation({ status: 'EXECUTION_FAILED' }).score).sort(),
    ['blocker_free', 'evidence_coverage', 'observation_coverage']);
});

test('worker records evaluation after the result and handles staged deployment', () => {
  const source = read('supabase/functions/nexus-agent-runtime/index.ts');
  assert.match(source, /buildTaskEvaluation\(execution\)/);
  assert.match(source, /db\.rpc\("nexus_record_task_evaluation"/);
  assert.ok(source.indexOf('nexus_save_task_result') < source.indexOf('nexus_record_task_evaluation'));
  assert.match(source, /evaluationCode !== "PGRST202" && evaluationCode !== "42883"/);
  assert.match(source, /evaluation_recorded: evaluationRecorded/);
});

test('NEXUS chat exposes owner-scoped evaluation reads', () => {
  const source = read('supabase/functions/nexus-chat/index.ts');
  assert.match(source, /if\(action==="evaluation_report"\)/);
  assert.match(source, /db\.rpc\("nexus_task_evaluations",\{p_owner_subject:owner,p_task_id:taskId\}\)/);
  assert.match(source, /db\.rpc\("nexus_evaluation_report_by_correlation",\{p_owner_subject:owner/);
  assert.match(source, /evaluation_report reads the deterministic, owner-scoped evaluation verdict/);
});

test('evaluation migration keeps least privilege and owner scope', () => {
  const sql = read('supabase/nexus-migrations/20261207_0012_nexus_task_evaluation.sql');
  assert.match(sql, /security definer set search_path = pg_catalog, nexus/);
  assert.match(sql, /where e\.task_id = p_task_id and t\.requested_by = p_owner_subject/);
  assert.match(sql, /where t\.requested_by = p_owner_subject/);
  assert.match(sql, /revoke all on function public\.nexus_record_task_evaluation/);
  assert.match(sql, /grant execute on function public\.nexus_record_task_evaluation/);
  assert.doesNotMatch(sql, /count\(distinct owner_subject\)/);
});
