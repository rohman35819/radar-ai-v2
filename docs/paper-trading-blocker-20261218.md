# Paper Trading Engine — status and blocker — 18 December 2026

Status: **BLOCKED**, not CLOSED. Everything that can be done without changing safety rules or production state has been done.

## Acceptance criteria audit

| Criterion | Status | Evidence |
|---|---|---|
| Real market data + real Quant pipeline provides a signal | **BLOCKED** | No `SIGNAL_READY` at unchanged 0.65/0.60 gates found in fresh or historical public data (see scans below). |
| Signal validated before entry | PASS | `src/paper/proposal-source.mts`, `src/paper/staged-exit.mts`, `test/paper-mvp.test.js`. |
| Entry price + position sizing | PASS | `src/paper/decision-sizing.mts`, `src/quant/risk-budget.mts`, `PAPER_MVP_CONFIG`. |
| SL + TP1/TP2/TP3 required | PASS | `validateProposalLevels`, staged exit ledger, migration `20261211_0011`. |
| Risk/reward, fees, slippage validated | PASS | `src/paper/accounting.mts`, `test/paper-accounting.test.js`. |
| Automatic virtual entry only when all gates pass | PASS | `PaperTaskRunner`, `test/paper-task-runner.test.js`, fault-injection tests. |
| Durable position/intent/fill/event persistence | PASS | `src/paper/durable-store.mts`, SQL migrations `0009`/`0011`, smoke tests. |
| Idempotency prevents duplicate positions | PASS | `test/paper-worker-fault-injection.test.js`, SQL smoke replay tests. |
| Partial TP and full close | PASS (mechanics) | `test/paper-mvp.test.js` labelled drill fixtures; no genuine signal available. |
| Restart recovery | PASS | `test/paper-durable-store.test.js`, fault-injection restart test. |
| Rejection reasons persisted | PASS | `nexus.quant_ict_quant_decisions` RPC + `paper` audit events. |
| Negative/retry/duplicate/recovery tests | PASS | 52 `paper-*` tests pass locally (QA-counted). |

## Why BLOCKED

The only unmet criterion is the requirement that a **genuine** Quant signal become a paper position. Under the unchanged Quant gates (`0.65` composite, `0.60` risk), no qualifying signal was found:

- Fresh public Binance spot scan via `scripts/paper-mvp.mjs --mode=scan`: 8 combinations (BTC/ETH × M15/M30/H1/H4), 0 candidates; max |score| `0.416716` on 17 Dec 2026.
- Broader fresh scan: 10 symbols × 7 timeframes (M5/M15/M30/H1/H4/D1/W1), real public klines, 0 candidates. Reproducible via `scripts/paper-real-signal-scan.mjs`; output `data/paper-real-signal-scan/scan.json`.
- Historical official Binance USD-M futures 1h data (BTC/ETH/SOL, Jan 2025): 0 candidates at unchanged threshold. Reproducible via `scripts/paper-historical-signal-scan.mjs`; output `data/paper-historical-signal-scan/scan.json`.
- Production has no `ACCEPTED` decision yet: ledger migration/RPCs are not deployed (BOS-gated), and deployed Quant Agent reports `NO_SIGNAL`/`WARMUP_REQUIRED`.

Creating a position from a synthetic or labelled fixture would satisfy mechanics but violate the explicit instruction to use a real signal. Lowering the threshold is forbidden. Therefore the engine cannot be honestly closed at this time.

## What was added in this slice

- `scripts/paper-trading-real-signal-proof.mjs`: readiness proof that re-evaluates the real Quant engine at a recorded genuine signal bar, opens a virtual position via the canonical task runner, applies subsequent real closed candles as marks, verifies partial/full exits, restart recovery and replay idempotency. It **fails closed** with `NO_REAL_SIGNAL_FIXTURE` until a genuine signal exists; no fixture is created.
- `test/paper-real-signal-proof.test.js`: guards fail-closed behaviour, unchanged gates and safety flags.
- CI step asserting the fail-closed result on every exact head.

## Gate enforcement note

`scripts/paper-mvp.mjs` now uses the same unchanged `CONFIG.signal_threshold` (0.65) in its paper executor config, so a direct `--proposal-file` with a weak score cannot bypass the Quant gate. `PaperTaskRunner` still relies on `signal.valid` produced by validated callers; the real-signal proof explicitly re-evaluates the engine and rejects scores below the configured threshold.

## Required unblocking decision (BOS only)

Choose one:
1. Approve deployment of the ICT→Quant→Risk→Proposal ledger bridge to production and allow time for a genuine `ACCEPTED` decision from live data; then run the real-signal proof unchanged.
2. Explicitly authorize a **labelled technical integration fixture** as sufficient evidence of paper-engine mechanics, with the honest note that no genuine signal was available. This does not change thresholds or claim a profitable strategy.
3. Explicitly approve a strategy/threshold change after proper validation. This task does not do so.

No option above was taken without BOS approval.

## CI evidence (exact head)

PR #444 head `b680e0d053519e684711362e91ca092d451abec9`: tests `50132513640`, security `50132565457`, branch policy SUCCESS. Merge `5e8b91168ab301a6b0c997eb797905e5b870788d`: tests `50133095366`, security `50133095251` SUCCESS. PR #446 head `3824a0b071e6e68b88e8f85f2eaee0e771482a82`: tests `50139472950` / `50139526288`, security `50139526834` SUCCESS. Post-merge `6261cae2ee51bb50d50117c5f3f6757302f7abbd`: tests `50139942073`, security `50139942330` SUCCESS. Every run keeps `NO_REAL_SIGNAL_FIXTURE` fail-closed behaviour.

## Safety

No order, testnet order, withdrawal, private account, live trading, production migration/deploy, Kill Switch, Autonomy Stage, threshold, `paper_trade`/`execute_trade`/`withdraw` change. Rp0.
