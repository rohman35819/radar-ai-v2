'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/paper-mvp.mjs');
const FILTERS = { tick_size: 0.1, step_size: 0.01, min_quantity: 0.01, min_notional: 5 };

function proposal(overrides = {}) {
  return {
    symbol: 'BTCUSDT', direction: 'LONG', as_of: new Date().toISOString(),
    reference_price: 100, provenance_ref: 'paper-mvp-filter-guard-test',
    stop_loss_price: 99, tp1_price: 102, tp2_price: 104, tp3_price: 106,
    quantity: 1.25, notional_usd: 125, real_signal: false,
    applied_filters: FILTERS, ...overrides,
  };
}

function runProposal(file, dir, extraArgs = []) {
  const out = execFileSync(process.execPath, [SCRIPT, `--mode=run`, `--dir=${dir}`,
    `--proposal-file=${file}`, ...extraArgs], { encoding: 'utf8', timeout: 30000 });
  return JSON.parse(out);
}

test('paper-mvp re-validates carried applied_filters and explicit filters file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-paper-filter-guard-'));
  try {
    const write = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj, null, 2));
      return p;
    };
    const okFile = write('ok.json', proposal());
    const okReport = runProposal(okFile, path.join(tmp, 'out-ok'));
    assert.notEqual(okReport.status, 'PROPOSAL_REJECTED');

    const offTick = write('off-tick.json', proposal({ tp2_price: 104.03 }));
    const tickReport = runProposal(offTick, path.join(tmp, 'out-tick'));
    assert.equal(tickReport.status, 'PROPOSAL_REJECTED');
    assert.ok(tickReport.reasons.includes('PRICE_TICK_ALIGNMENT'));

    const offStep = write('off-step.json', proposal({ quantity: 1.234 }));
    const stepReport = runProposal(offStep, path.join(tmp, 'out-step'));
    assert.equal(stepReport.status, 'PROPOSAL_REJECTED');
    assert.ok(stepReport.reasons.includes('QUANTITY_STEP_ALIGNMENT'));

    const noCarried = write('no-carried.json', proposal({ applied_filters: undefined, tp2_price: 104.03 }));
    const filtersFile = write('filters.json', FILTERS);
    const explicitReport = runProposal(noCarried, path.join(tmp, 'out-explicit'), [`--filters-file=${filtersFile}`]);
    assert.equal(explicitReport.status, 'PROPOSAL_REJECTED');
    assert.ok(explicitReport.reasons.includes('PRICE_TICK_ALIGNMENT'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('cycle driver and drill pass applied_filters into normaliseProposalFile', () => {
  const driver = fs.readFileSync(path.join(ROOT, 'scripts/ict-quant-paper-cycle.mjs'), 'utf8');
  assert.match(driver, /normaliseProposalFile\(sized\.decision, publicFilters\.filters\)/);
  const drill = fs.readFileSync(path.join(ROOT, 'scripts/ict-quant-paper-drill.mjs'), 'utf8');
  assert.match(drill, /normaliseProposalFile\(sized\.decision, sized\.decision\?\.trade_plan\?\.applied_filters\)/);
});
