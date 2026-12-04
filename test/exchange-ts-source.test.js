'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('Exchange Hub source of truth is TypeScript and artifacts are generated from it', () => {
  for (const source of ['src/exchange-hub/exchanges.ts', 'src/exchange-hub/routes.ts', 'src/exchange-hub/trading.ts', 'src/exchange-hub/order-adapter.ts']) {
    assert.match(read(source), /TypeScript source for the/);
  }
  assert.match(read('lib/exchanges.js'), /Compiled to lib\/exchanges\.js/);
  assert.match(read('lib/exchange-hub/routes.js'), /Compiled to lib\/exchange-hub\/routes\.js/);
  assert.match(read('public/trading.js'), /Compiled to public\/trading\.js/);
  assert.match(read('lib/exchange-hub/order-adapter.js'), /Compiled to lib\/exchange-hub\/order-adapter\.js/);
  assert.match(read('scripts/build-exchange.js'), /stripTypeScriptTypes/);
  assert.match(read('package.json'), /"build:exchange"/);
});

test('Exchange Hub TypeScript build regenerates the committed JavaScript artifacts', () => {
  const before = ['lib/exchanges.js', 'lib/exchange-hub/routes.js', 'public/trading.js', 'lib/exchange-hub/order-adapter.js'].map((p) => read(p));
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', 'scripts/build-exchange.js'], { cwd: root });
  const after = ['lib/exchanges.js', 'lib/exchange-hub/routes.js', 'public/trading.js', 'lib/exchange-hub/order-adapter.js'].map((p) => read(p));
  // Type erasure may preserve harmless source whitespace differently from the
  // hand-reviewed generated artifact. Compare executable token text, not layout.
  const normalize = (value) => value.replace(/\\s+/g, '');
  assert.deepEqual(after.map(normalize), before.map(normalize));
});
