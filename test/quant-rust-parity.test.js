'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const manifest = path.join(root, 'rust/quant-input/Cargo.toml');
const rustAvailable = spawnSync('cargo', ['--version'], { stdio: 'ignore' }).status === 0;

const CASES = [
  { symbol: 'BTCUSDT', series: { BTCUSDT: 140, ETHUSDT: 140 } },
  { symbol: 'ETHUSDT', series: { BTCUSDT: 140, ETHUSDT: 140 } },
  { symbol: 'SOLUSDT', series: { ETHUSDT: 140, SOLUSDT: 140, BTCUSDT: 140 } },
  { symbol: 'BTCUSDT', series: { BTCUSDT: 140 } },
  { symbol: 'BTCUSDT', series: { ETHUSDT: 0 } },
  { symbol: 'not-a-symbol', series: { ETHUSDT: 140 } },
];

function toLineInput(testCase) {
  return [testCase.symbol,
    ...Object.entries(testCase.series).map(([symbol, count]) => `${symbol} ${count}`)].join('\n') + '\n';
}
function parseRust(output) {
  const line = output.trim();
  if (line === 'null') return null;
  const [benchmark_symbol, peers, self_excluded, source] = line.split('|');
  return { benchmark_symbol, peer_symbols: peers ? peers.split(',') : [],
    self_excluded: self_excluded === 'true', source };
}
function expectedFromTypeScript(selection) {
  if (!selection) return null;
  return { benchmark_symbol: selection.benchmarkSymbol,
    peer_symbols: Object.keys(selection.peerCandles).sort(),
    self_excluded: selection.selfExcluded, source: selection.source };
}

test('RP-01: isolated Rust Quant selector matches the TypeScript selector on every case', { skip: !rustAvailable && 'cargo unavailable' }, async () => {
  const { selectExternalBenchmark } = await import('../src/quant/benchmark-input.mts');
  for (const testCase of CASES) {
    const series = Object.fromEntries(Object.entries(testCase.series)
      .map(([symbol, count]) => [symbol, Array.from({ length: count }, () => ({ close: 1 }))]));
    const expected = expectedFromTypeScript(selectExternalBenchmark({ symbol: testCase.symbol, series }));
    const run = spawnSync('cargo', ['run', '--quiet', '--offline', '--manifest-path', manifest,
      '--bin', 'benchmark-parity'], { input: toLineInput(testCase), encoding: 'utf8', cwd: root, maxBuffer: 1 << 20 });
    assert.equal(run.status, 0, `cargo run failed: ${run.stderr}`);
    assert.deepEqual(parseRust(run.stdout), expected, `parity mismatch for ${testCase.symbol}`);
  }
});

test('RP-02: Rust port does not remove or replace the authoritative TypeScript module', () => {
  const fs = require('node:fs');
  assert.ok(fs.existsSync(path.join(root, 'src/quant/benchmark-input.mts')));
  assert.ok(fs.existsSync(path.join(root, 'supabase/functions/nexus-quant-agent/quant/benchmark-input.mts')));
  const source = fs.readFileSync(path.join(root, 'rust/quant-input/src/lib.rs'), 'utf8');
  assert.match(source, /parity port of `src\/quant\/benchmark-input\.mts`/);
  assert.doesNotMatch(source, /place_order|withdraw\s*\(|live_trading|execute_trade/i);
});
