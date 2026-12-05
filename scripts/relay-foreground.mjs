#!/usr/bin/env node
/**
 * Foreground, read-only bootstrap check for the Termux task relay.
 *
 * Uses the already authenticated `gh` CLI. The token is never read, printed,
 * logged or stored by this script. Default mode is --once --dry-run: it fetches
 * only explicitly labelled task issues, validates the strict contract and
 * prints a redacted summary. It performs no edit, commit, push, PR or merge.
 */
import { execFileSync } from 'node:child_process';
import { parseTaskIssue, TaskContractError } from '../src/relay/task-contract.mts';

const args = new Set(process.argv.slice(2));
if (!args.has('--once') || !args.has('--dry-run')) {
  console.error('SAFETY: only --once --dry-run is enabled in this bootstrap. No execution mode is active.');
  process.exit(2);
}
const repo = 'rohman35819/radar-ai-v2';
const owner = 'rohman35819';
const label = 'agent-task-stage2';
try {
  execFileSync('gh', ['auth', 'status'], { stdio: 'ignore' });
} catch {
  console.error('AUTH_REQUIRED: run `gh auth login` first. Token values must never be pasted here.');
  process.exit(3);
}
const raw = execFileSync('gh', ['api', `repos/${repo}/issues?labels=${label}&state=open&per_page=20`], { encoding: 'utf8' });
const issues = JSON.parse(raw);
if (!Array.isArray(issues)) throw new Error('ISSUES_INVALID');
const accepted = [];
const rejected = [];
for (const issue of issues) {
  try {
    const task = parseTaskIssue({
      number: issue.number, author_login: issue.user?.login ?? '',
      title: String(issue.title ?? ''), body: String(issue.body ?? ''),
      labels: (issue.labels ?? []).map((label) => String(label.name ?? label)),
      updated_at: String(issue.updated_at ?? ''),
    }, owner, Date.now());
    accepted.push({ number: issue.number, task_id: task.task_id, task_type: task.task_type, provenance_ref: task.provenance_ref });
  } catch (error) {
    rejected.push({ number: issue.number, code: error instanceof TaskContractError ? error.code : 'PARSE_ERROR' });
  }
}
console.log(JSON.stringify({ mode: 'dry-run', repository: repo, label, accepted, rejected, no_write: true }, null, 2));
