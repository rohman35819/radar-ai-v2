'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const workflow = () => fs.readFileSync(
  path.join(__dirname, '..', '.github/workflows/nexus-agent-platform-activation.yml'), 'utf8'
);

function gateScript() {
  const yml = workflow();
  const startMarker = '- name: Enforce dispatch ref, exact SHA, confirmation and reason';
  const start = yml.indexOf(startMarker);
  assert.notEqual(start, -1, 'gate step not found');
  const runStart = yml.indexOf('        run: |\n', start);
  assert.notEqual(runStart, -1, 'gate run block not found');
  const nextStep = yml.indexOf('      - name:', runStart + 11);
  assert.notEqual(nextStep, -1, 'next step not found');
  const raw = yml.slice(runStart + '        run: |\n'.length, nextStep);
  return raw.split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');
}

function withRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-gate-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), 'gate fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test',
    'commit', '-q', '-m', 'fixture'], { cwd: dir });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  const script = path.join(dir, 'gate.sh');
  fs.writeFileSync(script, gateScript(), { mode: 0o700 });
  try {
    return fn(dir, script, sha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function expectGateFailure(fn, pattern) {
  try {
    fn();
  } catch (error) {
    const text = String(error.stderr ?? '') + String(error.stdout ?? '') + String(error.message ?? '');
    assert.match(text, pattern);
    return;
  }
  assert.fail('expected gate failure');
}

function runGate(dir, script, overrides = {}) {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  const env = {
    ...process.env,
    ACTION: 'preflight',
    EXPECTED_SHA: sha,
    CONFIRMATION: '',
    REASON: '',
    ROLLBACK_SHA: '',
    REF: 'refs/heads/develop',
    ACTOR: 'test',
    GITHUB_SHA: sha,
    ...overrides,
  };
  return execFileSync('bash', [script], { cwd: dir, env, encoding: 'utf8' });
}

test('gate accepts preflight as a read-only action without mutation confirmation', () => {
  withRepo((dir, script) => {
    const out = runGate(dir, script);
    assert.match(out, /Owner gate passed for action=preflight/);
  });
});

test('gate still requires confirmation and reason for mutating actions', () => {
  withRepo((dir, script) => {
    expectGateFailure(() => runGate(dir, script, { ACTION: 'apply' }),
      /Missing explicit activation confirmation/);
    expectGateFailure(() => runGate(dir, script, {
      ACTION: 'apply',
      CONFIRMATION: 'ACTIVATE_AGENT_PLATFORM',
      REASON: 'too short',
    }), /Reason must be 10-500 characters/);
  });
});

test('gate rejects wrong SHA and wrong dispatched ref for preflight', () => {
  withRepo((dir, script) => {
    expectGateFailure(() => runGate(dir, script, { EXPECTED_SHA: 'a'.repeat(40) }),
      /expected_sha must equal the dispatched commit/);
    expectGateFailure(() => runGate(dir, script, { REF: 'refs/heads/main' }),
      /Activation must be dispatched from develop/);
  });
});

test('workflow keeps reviewer, checksum and preflight jobs after hotfix', () => {
  const yml = workflow();
  assert.match(yml, /verify\|preflight\) ;;/);
  assert.match(yml, /required_reviewers/);
  assert.match(yml, /sha256sum --check --strict/);
  assert.match(yml, /inputs\.action == 'preflight'/);
});
