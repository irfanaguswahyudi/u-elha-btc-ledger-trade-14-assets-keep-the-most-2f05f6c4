# TEST_RESULTS.md — u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4

Bounty: "BTC Ledger: Trade 14 Assets, Keep the Most BTC" ($50, FREE entry).
Practice window 2026-12-01T00:15Z–2026-12-04T00:00Z, 288 steps × 15 min.
All grade-local runs below use `--driver process` (docker unavailable).

## 1. Grade-local, full practice window (authoritative)

Command (from the kit dir):

```sh
node cli/makefun.mjs grade-local --kit . --bot ~/workspace/makefun-bounty/packages/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4 --driver process
```

Verbatim result (2026-12-05 ~00:10 WIB; re-run after the final audit fixes —
identical numbers):

```text
kit u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4 dev: verified 17 files
dataset btc-ledger-01-dev: ETH, SOL, RAY against BTC, 288 steps of 15 minutes, 864 candle lines
grading: two executions
status    finished
score     1006375907572 pBTC  (the rank key: final BTC x (1 - worst drawdown), floored once)
final BTC 1013946920719 pBTC, worst drawdown 7466 millionths (keep 1012875958634 / 1020495871969)
trading   3 trades (ETH 3, SOL 0, RAY 0), 0 of 864 decisions rejected, fees 2448308223 pBTC
bar       met (trades ok)
L1 regrade        reproduced byte for byte
```

| Bot | Score (pBTC) | Final BTC | Worst DD | Trades | Fees (pBTC) |
|---|---|---|---|---|---|
| **This bot** | **1,006,375,907,572** | 1.013947 | 0.75% | 3 | 2,448,308,223 |
| Hold baseline | 1,000,000,000,000 | 1.000000 | 0% | 0 (bar NOT met) | 0 |
| Fallback-only baseline | 999,191,330,275 | 0.999737 | 0.05% | 2 | 1,201,014,206 |
| Momentum baseline | 620,892,344,722 | 0.787967 | 21.20% | 440 | 232,407,921,365 |

Fallback-only = hold until step 277, buy 20% ETH, sell step 278 (grade-local,
`~/workspace/makefun-bounty/scratch/fallback-only/main.ts`). It is the honest
eligible minimum: clearing the ≥1-trade bar costs ~0.12% in fees. This bot
beats it by ~7.18M pBTC (+0.72%) on practice — the whole margin is the one
late-rally episode.

Decisions (from the replay log): buy 20% ETH step 239, buy 20% ETH step 245
(add-on), sell 100% ETH step 278 (forced-exit window). The momentum
baseline's 440 trades burned 23% of capital in fees alone — the reason this
bot trades at most a few times per window.

## 2. Split validation (belah-1 vs belah-2)

Method: a local replay harness (`/tmp/replay.mjs`, kept outside the package)
that mirrors the ledger rules exactly — same BigInt math as the kit's
`ledger.ts` (quoted prices `floor(USD_asset × 10¹² / USD_BTC)`, fee 9970/10000,
fill at next open, score `floor(F × keep_num / keep_den)`). Grade-local
cannot grade a sliced dataset because it verifies the manifest
`dataset_sha256`. The harness was validated first: on the full window it
reproduces grade-local **exactly** (score 1006375907572, final
1013946920719, DD 7466 ppm, 3 trades).

| Window | Score (pBTC) | Final BTC | Worst DD | Trades |
|---|---|---|---|---|
| Belah-1 (steps 1–144) | 1,000,000,000,000 | 1.000000 | 0% | 0 |
| Belah-2 (steps 145–288) | 1,008,824,947,021 | 1.016414 | 0.75% | 2 buys* |

\* In the belah-2 run the position is closed by the harness end-sale (the
slice ends at step 288), so only the 2 buys count as trades; in the full run
the same episode ends with the forced-exit sell at step 278.

Reading (honest): there is **no edge in belah-1** — the market was flat and
the bot correctly stayed in cash (0 trades, 0 loss). The edge is the late
rally in belah-2, captured once (ETH 239→278). The bot beats hold in the
full window (+0.64%) and in belah-2 (+0.88%), and matches hold in belah-1.
Caveat: belah-2 is NOT independent out-of-sample validation — it contains
the same rally episode as the full run, and the split replay resets
indicator warmup and closes the position by end-sale instead of the forced
exit. No claim about live rank is made from these dev numbers (dev
overstates live in past races by ~10–36×).

## 3. Determinism

Grade-local runs the bot twice and reports `L1 regrade reproduced byte for
byte`. The bot uses no `Date`/`Math.random` (only price history + fixed
parameters). Two independent grade-local runs (before and after the audit
fixes) gave identical scores.

## 4. Tuning history (3 rounds, then stopped)

- v1: design defaults (ATR from quoted high/low). Full score 988,351,727,189
  — worse than hold. Root cause found by diagnosis: quoted high/low are
  widened ratios, so ATR read 1.8–3.2% and the volatility filter blocked the
  real rally; the only trade was a RAY wiggle that lost money.
- v2: volatility from close-to-close |log returns| + cross-asset confirmation
  + trailing stop widened 1%→2%. Full 993,418,354,526 — still below hold:
  the "two closes below falling EMA8" rule exited the rally at step 255.
- v3: removed the EMA8 exit (stop + EMA24-break remain). Full
  1,006,375,907,572. Accepted; further tuning would overfit one rally.
- Audit fixes (Mode MAX audit 76/100, see §5): zero-price guard, global
  pending sweep on gaps, time-derived step index, exact-BigInt E valuation.
  Scores unchanged after these fixes (verified by replay + grade-local).

## 5. Mode MAX audit (code audit, not judge critique)

- Design call (1×): strategy design + pseudocode + parameters.
- Audit call (1×, full `main.ts` reviewed): **76/100**. Findings fixed by my
  own edits: (1) KRITIS — zero open/close → BigInt division by zero crash;
  (2) SEDANG — pending order locks the bot if its asset's next candle is
  missing; (3) SEDANG — step index counted lines, drifting under gaps;
  (5) RENDAH — E estimated via `Number` rounding. (4) SEDANG — fallback /
  forced-exit timing at stream end: not applicable, the window is always
  288 steps per RULES with 10 steps of buffer (277/278 vs 287).
- Judge critique R1 (Mode MAX, full code + results): NO SCORE GIVEN — the
  reply was a short reasoning paragraph, not a scored verdict. Two
  substantive findings: (F1) fallback pick recomputed per line could chase
  itself across the step and never buy; (F2) `baseStreak` went stale while
  entries were blocked. Plus a methodology caveat: belah-2 replay never
  triggers the forced exit (144 steps), so it is not directly comparable
  to the full run. F1/F2 fixed by own edits (latch + per-line streak
  maintenance); grade-local re-run IDENTICAL (score 1006375907572).
- Judge critique R2 (Mode MAX, fixed code): **68/100 — PERLU PERBAIKAN**,
  ceiling ~80/100 after robustness + documentation fixes. Findings fixed
  by own edits: (1) fallback now a retry state machine, steps 271–286,
  done only on inferred fill; (2) zero-price guard now numeric (catches
  `"00"`); (3) freshness — streak resets on any gap, peer confirmation
  max 2 steps old; (5) strategy entries stop at step 270, add-on gated
  the same, so no fill lands one candle before forced exit; (6) no sell
  order on the last step (287); (7) docs corrected — breakout is highest
  CLOSE, not high; (8) time exit now clocks the last NEW HIGH with
  current gain, not peak gain; (9) 1.5% documented as a trigger, not a
  loss bound; (15) fallback-only eligible baseline added (999,191,330,275);
  (16) docs distinguish results vs hypotheses vs guarantees; (17) synthetic
  robustness tests added (see §6); (18) unused highs/lows storage removed,
  sell-100% construction deduplicated into `sellAll`. Grade-local re-run
  after ALL R2 fixes: IDENTICAL — score 1006375907572, final
  1013946920719, DD 7466 ppm, 3 trades, 0 rejected.
  Not fixed / structural (stated ceiling): (10) single-episode evidence —
  no second practice window exists, so the edge stays unvalidated
  out-of-sample; (11) many degrees of freedom vs one episode — no ablation
  run, tuning was capped at 3 rounds to limit overfit; (13) the strategy
  needs a late, gradual rally — a fast or early rally may be missed;
  (14) first-qualifier asset priority, no cross-asset ranking; (4) step
  index anchored at the first valid line — mitigated by the 16-step
  fallback retry window, documented in STRATEGY.md.
- Judge critique R3 (Mode MAX, fixed code): **82/100 — PERLU PERBAIKAN**,
  ceiling 85–87/100 after the remaining small fixes. Findings fixed by own
  edits: (1) MAYOR — slot-aware pending sweep: a pending order is dropped
  as soon as a later asset's line at the fill timestamp proves its slot
  passed (regression test D added: ETH missing on even steps 272–286 →
  fallback buys SOL at step 272, bar met); (3) minA floor REMOVED — smooth
  low-vol trends no longer rejected (practice-neutral, verified by
  grade-local variant: score unchanged); (5) add-on now requires a STRICT
  new high; anti-chase on the add-on was TESTED and REVERTED — it delayed
  the practice add-on and cost −0.13% of score (1,005,096,806,524 vs
  1,006,375,907,572), so it stays off, documented in code; (8) fallback
  pick now admits atr = 0 (eligibility = history + freshness); (9)
  fallback positions exit at the first opportunity after the fill (~2
  candles exposure); (10) literals deduped — noteEquity now derives the
  150bp threshold from P.maxDrawdown, add-on weight from P.addOnPct /
  P.maxWeightPct. Grade-local after ALL R3 fixes: IDENTIK —
  score 1006375907572, final 1013946920719, DD 7466 ppm, 3 trades.
  Not fixed / structural: (2) no ablation / no second window — ceiling
  stands; (4) split-replay horizon note — documented below in §2;
  (6) first-qualifier asset priority — design choice, documented;
  (7) risk-budget sizing — not implemented, documented as limitation.
- Judge critique R5 (Mode MAX, fixed code): **70/100 — PERLU PERBAIKAN**,
  ceiling FINAL ~80/100. Judge scores oscillate (R2 68 → R3 82 → R4 74 →
  R5 70) — the level, not the point value, is the signal; R5 states its
  verdict is final for this architecture. Findings fixed by own edits
  (LAST ROUND — no R6): (1) KRITIS — fallback PINNED to one fixed asset
  (ETH) with a proof of the ≥1-trade bar under the ≤5-missing-candles
  tolerance (regression test F added: rotating missing fill candles, 4
  per asset → buys ETH@271, ETH@273, inferredFills=1); (2) MAYOR —
  add-on risk budget now an exact BigInt stop-out simulation including
  BOTH legs' 0.3% fees (the old formula understated risk: 0.80% vs the
  correct 0.98% in the judge's example); (3) MAYOR — the same stop-out
  budget check now applies to the FIRST entry, not only the add-on.
  Grade-local after ALL R5 fixes: IDENTIK — score 1006375907572, final
  1013946920719, DD 7466 ppm, 3 trades. Tests A–F all pass. Remaining
  items are structural only (single-episode evidence, no second window,
  no ablation, first-qualifier asset priority, t0-origin residual risk) —
  the ceiling is recorded below and work STOPS here per the plateau rule.

## 6. Robustness tests (not part of grading)

Fed the bot the 864 practice lines with injections: 1 malformed line, 1
zero-price line, 1 whole missing step (3 lines dropped), 1 empty line.
Result: 864 answers out, exit code 0, **0 bytes stderr**, same 2 buys + 1
sell decisions. No crash, no hang, no invalid output.

Synthetic-feed tests (`~/workspace/makefun-bounty/scratch/test-fallback.mjs`,
flat prices, 288 steps, `node main.ts` on stdin):
- A flat feed: fallback buys 20% at step 271, quick-exits (fallback
  episode) with a sell at step 272. 864 in / 864 out, exit 0, stderr 0.
- B RAY (latched calmest pick) missing steps 271–285: with the pinned-ETH
  fallback the bot buys ETH at step 271 (fills 272, quick-exit sells 272).
  849 in / 849 out, exit 0.
- C whole steps 100–101 missing: fallback buys at 271, sells at 272.
  858 in / 858 out, exit 0, stderr 0.
- D ETH missing on 4 even steps 272–284 (inside the 5-candle tolerance),
  SOL/RAY complete: fallback retries ETH at 271, 273, 275, 277, 279, 281,
  283, 285; the buy at 285 fills at 286 (first consecutive pair), sell at
  286. inferredFills=1. 857 in / 857 out, exit 0. (An earlier version of
  this test used 8 missing ETH candles — outside the tolerance — and
  expected a SOL buy under the old rotating pick; superseded by the
  pinned-ETH guarantee, test F.)
- E RAY vanishes after 270: with the pinned-ETH fallback the bot buys ETH
  at step 271 (fills 272). 847 in / 847 out, exit 0.
- F (R5#1 regression) rotating missing fill candles, 4 per asset (inside
  tolerance): ETH {272,276,280,284}, SOL {273,277,281,285}, RAY
  {274,278,282,286}. The old rotating pick ended with 12 buys, 0 fills;
  the pinned-ETH retry buys ETH@271, ETH@273 with inferredFills=1 (fill
  at 274). 852 in / 852 out, exit 0.

Split-methodology note (R3#4): each half replay runs as a FRESH process
(stepIdx resets to 0 at the half's first candle), so the 144-step halves
never reach the fallback window (271) or the forced exit (278) — belah-2
closes its position by end-sale, not by forced exit. The halves therefore
test the entry/exit rules under a shorter horizon, not the full policy.

## 7. Data exploration summary (drove the design)

Per-asset practice stats (ratio prices, log returns): total return
ETH +9.51% / SOL +7.08% / RAY +9.86%, all in belah-2; belah-1 flat
(+0.06% / −0.88% / +0.39%). Per-candle vol 0.19–0.34% (belah-1) vs
0.39–0.54% (belah-2). Lag-1 autocorr ETH −0.129, SOL −0.164, RAY +0.076.
Cross-corr ETH–SOL 0.783, ETH–RAY 0.487, SOL–RAY 0.602. Median
|close−open|/open 0.17–0.25% vs 0.6% round-trip fee.
