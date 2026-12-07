// Deterministic, observe/propose-only rubric for division task results.
// No provider call, no network, no authority: the verdict is derived only from
// the already-persisted execution status and bounded execution counts.
export const EVALUATOR_ID = 'division-worker-v1';
export const RUBRIC_VERSION = 'division-execution-v1';

const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));
const round4 = (value) => Math.round(clamp01(value) * 10000) / 10000;

export function buildTaskEvaluation(execution) {
  const findings = Array.isArray(execution?.findings) ? execution.findings : [];
  const evidence = Array.isArray(execution?.evidence) ? execution.evidence : [];
  const blockers = Array.isArray(execution?.blockers) ? execution.blockers : [];
  const status = typeof execution?.status === 'string' ? execution.status : 'EXECUTION_FAILED';
  const verdict = status === 'EXECUTED_PROPOSAL' ? 'pass'
    : status === 'INSUFFICIENT_DATA' ? 'inconclusive' : 'fail';
  return {
    verdict,
    score: {
      observation_coverage: round4(findings.length / 8),
      evidence_coverage: round4(evidence.length / 8),
      blocker_free: round4(1 - blockers.length / 8),
    },
    evaluator: EVALUATOR_ID,
    rubric_version: RUBRIC_VERSION,
  };
}
