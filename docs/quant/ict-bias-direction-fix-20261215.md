# Root cause fix — `ict_bias` vocabulary and paper direction — 15 December 2026

Branch: `fix/ict-bias-paper-direction-20261215` from `develop` `fb3e786e`.
Lead division: Division 04 Quant (paper adapter boundary); supporting Division 05 QA
via self-review under the active temporary override. No manual divisional review.

All changes are additive and fail-closed. No threshold, Kill Switch, autonomy stage,
capability, secret, migration, production migration, Edge deploy, scheduler/worker
flag, exchange order, testnet order or withdrawal was changed. Rp0 unchanged.

## 1. Root cause of `NO_VALIDATED_PROPOSAL`

`supabase/nexus-migrations/20261209_0021_nexus_ict_quant_proposal_ledger.sql`
constrains `nexus.quant_ict_quant_decisions.ict_bias` to
`BULLISH | BEARISH | NEUTRAL`, copied verbatim from
`nexus.quant_ict_scan_results.bias`. Both paper adapters instead treated the field
as if it already contained paper-side values:

- `src/paper/decision-sizing.mts`:
  `String(decision.ict_bias ?? plan.direction ?? '').toUpperCase()` then required
  `LONG`/`SHORT` → every genuine ACCEPTED row returned `DIRECTION_INVALID`.
- `src/paper/proposal-source.mts`:
  `String(value.ict_bias ?? plan.side ?? plan.direction).toUpperCase()` with the
  same requirement → every genuine ACCEPTED row returned
  `TRADE_PLAN_DIRECTION_INVALID`.

The existing fixture in `test/paper-mvp.test.js` used `ict_bias: 'SHORT'`, a value
the database constraint cannot store, so the suite never exercised the real path.

This is a vocabulary/interface bug, not a strategy or threshold problem. It is
distinct from the already-documented `NO_SIGNAL` cause (composite < 0.65 and risk
< 0.6, unchanged) and from the already-fixed self-benchmark bug in PR #416.

Runtime proof on public data (BTCUSDT, `data-api.binance.vision`, 299 closed bars,
15 Dec 2026): the real ICT detector produced `SIGNAL_READY` with `bias: BEARISH`
on M5, H1 and W1 (`ICT_CONFLUENCE_CONFIRMED`, confluence 65). A `BEARISH` ledger
row is therefore the *normal* input to this adapter, and the old code rejected it.

## 2. Fix

New shared, fail-closed mapper `src/paper/ict-direction.mts`:

- `BULLISH`/`LONG` → `LONG`
- `BEARISH`/`SHORT` → `SHORT`
- `NEUTRAL`, unknown, non-string, null/undefined → `null` (no invented direction)

`LONG`/`SHORT` remain accepted for legacy/native proposal files. Both paper
adapters now use the mapper instead of raw string comparison. All other gates
(ACCEPTED status, empty reason codes, geometry, price validity, risk budget,
exposure, safety contract) are unchanged.

## 3. Before / after evidence

Same real-vocabulary ACCEPTED ledger row run against the pre-fix modules at
`fb3e786e` and against the fixed modules:

| Stage | Before (`fb3e786e`) | After |
|---|---|---|
| `normaliseProposalFile` | `ok:false`, `TRADE_PLAN_DIRECTION_INVALID` | `ok:true`, `direction:SHORT` |
| `sizeAcceptedDecision` | `ok:false`, `DIRECTION_INVALID` | `ok:true`, positive notional/quantity |
| full chain → `validateProposalLevels` | blocked before proposal | `ok:true` |

Regressions: `test/ict-direction-adapter.test.js` ID-01…ID-06 (vocabulary mapping,
BEARISH sizing, BULLISH normalisation, NEUTRAL fail-closed, full chain, and a
source guard pinning the migration constraint). `test/paper-mvp.test.js` fixture
changed from the impossible `SHORT` to the real `BEARISH`, so the pre-existing
adapter test now covers the database vocabulary.

Local verification: targeted 6/6; full `npm test` 810/810; strict TypeScript
(5.9.3) clean.

Integration: PR #420 merged to `develop` as squash commit
`6171c84528eb842624e5b86dae8bc975faac0324` from exact head `0eca2483e612e1e1a71090921d6c7ac1920cc0a8`.
Exact-head CI: tests 49408207510 / 49408247277 SUCCESS, security 49408247442
SUCCESS, branch-source policy SUCCESS. Post-merge develop: tests 49408729941 and
security 49408730077 SUCCESS. No deployment, migration apply, Hostless/LIVE
claim, order or withdrawal followed from the merge.

## 4. Market-data validation (unchanged gates)

`node scripts/paper-mvp.mjs --mode=scan` on fresh public Binance spot klines
(BTCUSDT/ETHUSDT × M15/M30/H1/H4, 249 closed bars each, latest close
2026-12-14T23:00:00Z): **0 candidates**, all `NEUTRAL`, max |score| 0.444994
versus the unchanged 0.65 threshold. No signal was fabricated and no virtual
entry was opened. Win rate, profit factor, expectancy and drawdown remain
undefined with 0 closed trades.

## 5. Scope limit

This fixes the proposal-adapter half of `NO_VALIDATED_PROPOSAL`. It does not make
a signal appear: Quant still requires composite >= 0.65 and risk >= 0.6. The full
database chain from a fresh ICT SIGNAL_READY to a genuinely ACCEPTED decision
still needs the BOS-approved corrected Quant Agent/migration deployment and a
reachable futures proxy. No fake or labelled-fixture transaction was introduced
by this change.
