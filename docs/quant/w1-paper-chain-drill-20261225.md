# W1 → ICT → Quant ledger → Risk → Paper end-to-end drill — 25 December 2026

Status: **chain mechanics PROVEN on disposable PostgreSQL with a labelled drill
plan**; real-signal activation remains **BLOCKED** by the unchanged 0.65/0.60
Quant gates (extensive pre-registered evidence in §§302–306 of
`RADAR_AI_MASTER_CONTEXT.md`). Rp0. No threshold, Kill Switch, autonomy stage,
capability, secret, production control, order, testnet order or withdrawal was
changed. No production deploy or migration apply by this work.

## 1. What was actually executed

`scripts/ict-quant-paper-drill.mjs` against the 72-file CI migration chain on a
local disposable PostgreSQL (`127.0.0.1`, database `radar_test`):

1. **Real public data**: 300 BTCUSDT weekly klines from
   `data-api.binance.vision` (labelled public spot W1, not USDM futures).
2. **Real ICT detector** (`detectIctSetup`, timeframe `W1`):
   `SIGNAL_READY`, BEARISH, confluence **65**,
   `[CHOCH_BEARISH, BEARISH_FVG, BEARISH_ORDER_BLOCK]`,
   closed candle `2026-12-20T23:59:59.999Z`, last price 46442.97.
3. **Real W1 bridge enqueue** via `nexus_enqueue_due_ict_quant_tasks`
   (additive migration 0022, PR #418): `enqueued=1`, W1 `quant.analyze` task
   with `ict_result_id=13`, idempotency key
   `ict-quant:BTCUSDT:W1:...:quant-engine-b45-v1`.
4. **Fenced task start** and **durable decision** via
   `nexus_record_ict_quant_decision`: `ACCEPTED`, `reason_codes=[]`;
   replay of the same call returned `existing` (idempotent).
5. **Risk sizing** (`sizeAcceptedDecision`) → notional 1000 USD, quantity 10;
   **paper adapter** (`normaliseProposalFile`) → executable SHORT proposal,
   provenance bound to the decision idempotency key.
6. **Paper entry + staged exits** (`scripts/paper-mvp.mjs --mode=run`):
   entry fill at 99.99 with fee 0.4 and slippage 0.10001; marks drove
   `TP1`, `TP2`, `TP3` in order, each recorded once (no duplicate partial exit).
7. **Ledger reconciliation**: `balanced=true`, `closed_stages=[TP1,TP2,TP3]`,
   `status=CLOSED_TP`, `open_positions=0`,
   **realised +42.02570428808576 USD**, **equity 10042.025704288086 USD**,
   fees 0.78287657 USD, slippage 0.19571958 USD.
8. **Safety**: `paper_only=true`, `live_trading=false`, `execute_trade=false`,
   `withdraw=false`, `autonomy_stage=1`, `daily_budget_usd=0`,
   0 exchange orders, 0 testnet orders, `production_controls_modified=false`.

Full machine-readable evidence: `docs/quant/w1-chain-drill-evidence.json`.

## 2. Honest labelling

The **ICT result is genuine** (real public weekly candles, unchanged detector).
The **Quant trade plan (entry 100 / SL 102 / TP1 98 / TP2 96 / TP3 94 for
SHORT) is explicitly a `TECHNICAL_DRILL_FIXTURE`**, not a real Quant signal.
`proposal.real_signal=false` and `as_of` is refreshed for the drill because the
real paper risk gate correctly refuses a weeks-old W1 bar as stale. This proves
the chain plumbing, **not** that the strategy generates executable signals.

## 3. Related findings in this session

- Independent historical scan on 5 liquid symbols × M5/H1/H4, 999 closed bars
  each (14,985 bar evaluations): `max |A| = 0.501489`,
  **0 bars ≥ 0.65**, 0 `SIGNAL_READY`. Consistent with the pre-registered
  §§302–306 conclusion that the cause is intrinsic strategy design, not parsing,
  data freshness or the ICT detector.
- The `ict_bias` (BULLISH/BEARISH) → paper direction (LONG/SHORT) mapping gap
  was independently fixed and merged earlier as PR #420 (`6171c845`); no
  duplicate PR was created here.

## 4. Regression tests

`test/ict-quant-paper-drill.test.js` DRILL-01…04 (source guards: disposable DB,
real W1 ICT, labelled drill fixture, real SQL RPCs, risk sizing, paper adapter,
staged exits, no duplicate partial exits, no credentials/orders/withdrawals).

## 5. Remaining blocker and NEXT

There is still **0 genuine ACCEPTED decision** from the unchanged Quant gates,
so 0 real paper positions and undefined strategy win rate / profit factor /
expectancy / drawdown. Activation of production enqueue/worker is already
BOS-gated and out of scope here.

**NEXT:** BOS decision between (a) a separate, pre-registered strategy/alpha
research track that can demonstrate out-of-sample edge at the existing gates,
or (b) keeping the system in its current fail-closed proposal-only state. Do
not lower thresholds or promote drill fixtures as real signals.
