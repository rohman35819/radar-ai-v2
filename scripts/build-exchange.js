'use strict';

// Build Exchange Hub TypeScript sources into the JavaScript artifacts that
// Node and the browser actually run. Uses Node 24's type-erasure API, so the
// project stays dependency-free and works offline.
const fs = require('fs');
const path = require('path');
const { stripTypeScriptTypes } = require('module');

if (typeof stripTypeScriptTypes !== 'function') {
  console.error('Node >= 24 with stripTypeScriptTypes is required to build Exchange Hub TypeScript sources.');
  process.exit(1);
}

const root = path.join(__dirname, '..');
const jobs = [
  { src: 'src/exchange-hub/exchanges.ts', out: 'lib/exchanges.js' },
  { src: 'src/exchange-hub/routes.ts', out: 'lib/exchange-hub/routes.js' },
  { src: 'src/exchange-hub/order-adapter.ts', out: 'lib/exchange-hub/order-adapter.js' },
  { src: 'src/exchange-hub/trading.ts', out: 'public/trading.js' },
];

for (const job of jobs) {
  const source = fs.readFileSync(path.join(root, job.src), 'utf8');
  const stripped = stripTypeScriptTypes(source, { mode: 'strip' });
  const output = stripped.split('\n').map((line) => /^\s+$/.test(line) ? '' : line).join('\n');
  const target = path.join(root, job.out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, output);
  console.log('built ' + job.out + ' from ' + job.src);
}
