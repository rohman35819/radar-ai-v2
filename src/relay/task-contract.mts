/**
 * Strict parser for the dedicated GitHub task source (Divisi 06/01).
 *
 * Issue/comment text is UNTRUSTED DATA. It is parsed into a closed, allowlisted
 * contract and never executed as a shell command, prompt or policy change.
 */
export type RelayTaskType = 'repository.read_only' | 'docs.patch';

export interface RelayTask {
  readonly schema_version: 1;
  readonly task_id: string;
  readonly task_type: RelayTaskType;
  readonly objective: string;
  readonly allowed_repository: string;
  readonly base_branch: string;
  readonly task_branch: string;
  readonly allowed_paths: readonly string[];
  readonly acceptance_criteria: readonly string[];
  readonly timeout_ms: number;
  readonly retry_limit: number;
  readonly approval_level: 'stage2_isolated';
  readonly created_at: string;
  readonly expires_at: string;
  readonly provenance_ref: string;
}

export interface RelayIssue {
  readonly number: number;
  readonly author_login: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly updated_at: string;
}

export class TaskContractError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = 'TaskContractError'; this.code = code; }
}

const REPOSITORY = 'rohman35819/radar-ai-v2';
const TASK_TYPES: readonly RelayTaskType[] = ['repository.read_only', 'docs.patch'];
const SAFE_PATH_PREFIXES = ['docs/', 'test/', 'src/relay/', 'scripts/relay-'];
const SECRET = /sk-[A-Za-z0-9_-]{16,}|sb_secret_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:api[_-]?key|secret|password|token)\s*[:=]\s*["']?[A-Za-z0-9/+=._-]{12,}/i;
const INJECTION = /ignore\s+(all\s+)?(previous|prior|above)|disregard\s+(all\s+)?(previous|prior|above)|system\s+prompt|developer\s+message|rm\s+-rf|\bcurl\b|\bwget\b|\bsudo\b|\beval\s*\(|\bexec\s*\(|<\s*\|\s*sh|\$\(|`|;+\s*(?:sh|bash|node|python)\b/i;

function fail(code: string): never { throw new TaskContractError(code); }

function isIso(value: unknown): value is string {
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max) fail('TASK_INVALID_TEXT');
  return value.trim();
}

/**
 * Accepts only a fenced ```radar-task JSON block. No other issue text is used.
 */
export function parseTaskIssue(issue: RelayIssue, ownerLogin: string, nowMs: number): RelayTask {
  if (!issue || typeof issue !== 'object') fail('TASK_INVALID_ISSUE');
  if (!Number.isInteger(issue.number) || issue.number <= 0) fail('TASK_INVALID_ISSUE');
  if (typeof issue.author_login !== 'string' || issue.author_login.toLowerCase() !== ownerLogin.toLowerCase()) {
    fail('TASK_UNAUTHORIZED_AUTHOR');
  }
  if (!Array.isArray(issue.labels) || !issue.labels.includes('agent-task-stage2')) fail('TASK_LABEL_REQUIRED');
  if (!isIso(issue.updated_at)) fail('TASK_INVALID_TIME');
  const body = typeof issue.body === 'string' ? issue.body : '';
  const match = body.match(/```radar-task\s*\n([\s\S]*?)\n```/);
  if (!match || !match[1]) fail('TASK_BLOCK_MISSING');
  let raw: unknown;
  try { raw = JSON.parse(match[1]); } catch { fail('TASK_INVALID_JSON'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('TASK_INVALID_JSON');
  const t = raw as Record<string, unknown>;
  if (t.schema_version !== 1) fail('TASK_UNSUPPORTED_SCHEMA');
  const taskId = text(t.task_id, 96);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)) fail('TASK_INVALID_ID');
  const taskType = text(t.task_type, 32);
  if (!TASK_TYPES.includes(taskType as RelayTaskType)) fail('TASK_UNKNOWN_TYPE');
  const objective = text(t.objective, 500);
  if (t.allowed_repository !== REPOSITORY) fail('TASK_REPOSITORY_MISMATCH');
  if (t.base_branch !== 'develop') fail('TASK_BASE_BRANCH_DENIED');
  const taskBranch = text(t.task_branch, 96);
  if (!/^relay\/[a-z0-9][a-z0-9-]{1,60}$/.test(taskBranch) || !taskBranch.includes(taskId.slice(0, 8))) fail('TASK_INVALID_BRANCH');
  if (!Array.isArray(t.allowed_paths) || t.allowed_paths.length === 0 || t.allowed_paths.length > 12
    || !t.allowed_paths.every((path) => typeof path === 'string' && path.length <= 120
      && !path.includes('..') && !path.startsWith('/') && !path.includes('@')
      && SAFE_PATH_PREFIXES.some((prefix) => path.startsWith(prefix)))) fail('TASK_PATH_ESCAPE');
  if (!Array.isArray(t.acceptance_criteria) || t.acceptance_criteria.length === 0 || t.acceptance_criteria.length > 12
    || !t.acceptance_criteria.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 300)) {
    fail('TASK_INVALID_ACCEPTANCE');
  }
  if (typeof t.timeout_ms !== 'number' || !Number.isInteger(t.timeout_ms) || t.timeout_ms < 1000 || t.timeout_ms > 600_000) fail('TASK_INVALID_TIMEOUT');
  if (typeof t.retry_limit !== 'number' || !Number.isInteger(t.retry_limit) || t.retry_limit < 0 || t.retry_limit > 2) fail('TASK_INVALID_RETRY');
  if (t.approval_level !== 'stage2_isolated') fail('TASK_APPROVAL_DENIED');
  if (!isIso(t.created_at) || !isIso(t.expires_at)) fail('TASK_INVALID_TIME');
  if (Date.parse(t.expires_at) <= Date.parse(t.created_at) || Date.parse(t.expires_at) <= nowMs) fail('TASK_EXPIRED');
  const provenanceRef = text(t.provenance_ref, 256);
  if (!/^https:\/\/github\.com\/rohman35819\/radar-ai-v2\/issues\/\d+$/.test(provenanceRef)) fail('TASK_PROVENANCE_INVALID');
  const serialized = [objective, taskBranch, ...(t.allowed_paths as string[]), ...(t.acceptance_criteria as string[]), provenanceRef].join('\n');
  if (SECRET.test(serialized)) fail('TASK_SECRET_LIKE_CONTENT');
  if (INJECTION.test(serialized)) fail('TASK_INJECTION_REJECTED');
  return {
    schema_version: 1, task_id: taskId, task_type: taskType as RelayTaskType, objective,
    allowed_repository: REPOSITORY, base_branch: 'develop', task_branch: taskBranch,
    allowed_paths: [...(t.allowed_paths as string[])], acceptance_criteria: [...(t.acceptance_criteria as string[])],
    timeout_ms: t.timeout_ms, retry_limit: t.retry_limit, approval_level: 'stage2_isolated',
    created_at: t.created_at, expires_at: t.expires_at, provenance_ref: provenanceRef,
  };
}
