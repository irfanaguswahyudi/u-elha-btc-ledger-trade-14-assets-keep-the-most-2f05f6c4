# STRATEGY.md — BTC Ledger bot

Bot: single-asset trend rider, drawdown-first. Start 1 BTC, trades ETH / SOL /
RAY against BTC on 15-minute candles. One file, `main.ts`, no dependencies,
no network, fully deterministic (no `Date`, no `Math.random`).

## What the practice data actually showed

- All three assets gained +7–10% vs BTC over the 288-step practice window —
  but **all of it in the second half** (steps 145–288). The first half was
  flat (ETH +0.06%, SOL −0.88%, RAY +0.39%) with half the volatility.
- The second-half move was a **late rally** (concentrated in the last ~48
  steps), not a steady drift: 24-candle returns jump from ~0% to +3–9%.
- Median candle body is ~0.17–0.25% while a round trip costs 0.6% in fees.
  Trading every candle is guaranteed fee bleed (the momentum baseline does
  exactly this: 440 trades, −21% final BTC).
- Assets move together (return correlations 0.49–0.78). A move in one asset
  alone is usually noise; a move in several at once is a regime.

## Rules of the bot

**Entry (one asset at a time, first tranche 20% of total holdings E).**
All conditions must hold on two consecutive closes, plus this candle's
breakout filters:

- Trend: close > EMA8 > EMA24; EMA24 rising over 6 candles.
- Momentum: 24-candle return ≥ max(1.5%, 3×a) and 8-candle return
  ≥ max(0.5%, a), where `a` is realized volatility (SMA14 of |log return|).
- Efficiency: ER24 (net 24-candle move ÷ sum of |1-candle moves|) ≥ 0.30.
- Breakout: close above the highest CLOSE of the previous 24 candles
  (+0.05% buffer), last candle body ≤ 1.5×a (no chasing a spike), close not
  more than max(0.8%, 2×a) above EMA8. (Highest close, not highest high:
  the quoted highs are widened ratios — asset high over BTC low — so a
  high-based breakout would trigger on ratio noise, not on closes the
  engine fills/marks at.)
- **Cross-asset confirmation:** at least one other asset must satisfy the
  same base trend conditions, on a candle no more than two steps (30 min)
  old. This kills single-asset wiggles (in practice it filtered a RAY-only
  false breakout at step ~120 that lost money).
- No entry before 64 candles (warmup), none after step 270 (0-based):
  strategy entries stop 8 steps before the forced exit so a fill still has
  room to move before it is sold again — a buy that fills one candle
  before the forced exit is a wasted round trip.
- **Freshness:** a missing candle breaks the consecutive-close chain — the
  two-close streak resets on any gap, so two closes far apart in time
  cannot count as confirmation. Stronger: trend reads need 25 CONSECUTIVE
  closes — after any gap, entries and add-ons wait until 25 fresh
  consecutive closes exist, because R24/EMA/ER computed across a gap mix
  two regimes.

**Sizing — one-trip riding.** First tranche 20% of E. Exactly one add-on of
20% if, ≥4 candles after the first fill and while the step is still ≤ 270,
the position is up ≥ max(1%, 2×a), the trend conditions still hold on two
closes, and the close is a STRICT new high since entry. The add-on must
also fit the remaining drawdown budget: the loss if the whole enlarged
position exits at the trailing stop (plus exit fee) may not exceed the
1.5%-of-peak budget less the drawdown already suffered — if even the
minimum 20% tranche breaches it, the add-on is skipped. Max exposure ~40–50% of E. No averaging
down, no third tranche.

**Exits (sell 100% — the engine caps a sell at the whole position).**

- Trailing stop: 2% below the highest close since entry (or 4×a if wider);
  the stop only ever ratchets up.
- Trend break: close below EMA24 × 0.999.
- Time exit: 16 candles since the last NEW HIGH with the episode's NET
  gain still below max(0.8%, 1.5×a) — net liquidation value (proceeds +
  after-fee value of the position, less total spend), not the gain vs the
  first tranche alone. A position that peaked long ago and then goes flat
  times out — peak gain alone does not disable the exit.
- Position weight reaching 50% of E.
- Forced exit from step 278: sell any position so the fill lands before the
  end; no entries after step 270 (an order on the last step never fills).
  No sell order is issued on the last step (287) itself: it could never
  fill, and the engine's end-sale closes the position anyway.

**Chop / risk controls.**

- Cooldown after an exit fill: 16 candles if the episode won, 32 if it lost;
  plus a 4-candle global cooldown before any new entry.
- Risk lock (entries stop for the rest of the window): 2 losing episodes,
  3 completed episodes, or a 1.5% portfolio drawdown. The 1.5% is a
  TRIGGER that stops new entries, not a bound on losses: equity is only
  checked when a candle arrives and an exit fills at the next open, so a
  gap can overshoot it (with ~40% exposure, a 10% adverse asset move is
  ~4% of E before the exit fills).
- **Fallback trade (minimum-trade bar) as a retry state machine, PINNED TO
  ETH:** if nothing ever filled, the bot buys 20% of ETH on EVERY available
  ETH line from step 271 to 286 until a fill is inferred — never on merely
  issuing an order. Proof of the bar under the rules' missing-candle
  tolerance (an asset with >5 missing candles in 288 ungrades the window):
  steps 271–287 hold 17 ETH slots, at most 5 can be missing, so ≥12 are
  present and must contain a consecutive pair; retrying on every ETH line
  fills on the first such pair. Rotating the pick across assets breaks
  this: RAY is last in order, so a RAY pending has no later line in its
  fill step to prove the slot passed, and a rotating pattern of missing
  fill candles can starve 12 retries with only 4 missing candles per
  asset (regression test F). A pending strategy buy blocks fallback: if
  it fills, the bar is met; if it is dropped, a later step retries. Cost if
  the market is flat: ~0.12% in fees. A fallback position carries no edge
  thesis, so it is exited at the first decision opportunity after its fill
  (~2 candles of exposure) instead of riding to the forced exit.

**Volatility — a trap worth naming.** The quoted high/low are widened
ratios (asset high over BTC low and vice versa), so a true-range ATR built
from them reads 1.8–3.2% during the rally and the volatility filter blocks
every signal exactly when the trend arrives. Volatility here is measured
from close-to-close moves only. There is NO minimum-volatility floor: a
smooth trend (+0.1%/candle) is exactly the low-drawdown regime this score
rewards, and the return hurdles (R24/R8/ER) plus the stop carry the risk —
requiring volatility to be high enough would reject the best regime for
this metric. Volatility is capped above (a ≤ 0.85%) so wild chop is avoided.

## Fill inference (no fill reports exist)

The engine never reports fills. An order decided on a candle closing at `t`
fills at the open of the asset's next candle (the line closing at `t + 15
min`). The bot tracks cash and quantities itself in exact `BigInt`
(fee 9970/10000, value = floor(q×p/10¹²)) and reconciles each pending order
when that next line arrives — or drops it if the next line is later (no
candle: the order was rejected). The pending sweep is slot-aware: with the
fixed ETH → SOL → RAY order, a later asset's line at the fill timestamp
already proves the earlier asset's slot passed, so the dead pending is
dropped at once instead of waiting a whole extra step. Step index is derived from timestamps, so
a missing candle cannot shift warmup/cooldown/exit timing. A zero price is
checked numerically (any of open/high/low/close ≤ 0, so `"00"` is caught
too) and answered hold; malformed lines are hold; stderr is never written.

Known limitation: the step index is anchored at the first valid line
(`t0`), because the protocol sends no window metadata. If the first steps
of the window were entirely empty, the whole schedule (warmup, fallback,
forced exit) shifts late by that many steps. The fallback's 16-step retry
window is the mitigation: the ≥1-trade bar does not depend on one exact
step. Residual risk, stated honestly: a blackout of the first ~17 steps
would push the internal fallback window past the real end of the window.
The rules cap missing candles at 5 steps per asset before the window goes
ungraded, and the recorders sample every 2–10 s, so a multi-hour opening
blackout is not a realistic feed pattern — but the protocol does not
guarantee the first step has a candle, and the bot cannot detect the
shift from timestamps alone. Assets are taken in stream order (ETH first); no cross-asset ranking
of opportunity quality is attempted — one asset at a time, first qualifier
wins, cross-confirmation is the only filter.

## Practice results (grade-local, driver process)

| | Score (pBTC) | Final BTC | Worst DD | Trades |
|---|---|---|---|---|
| This bot | **1,006,375,907,572** | 1.013947 | 0.75% | 3 |
| Hold baseline | 1,000,000,000,000 | 1.000000 | 0% | 0 (bar not met) |
| Fallback-only baseline (buy 20% ETH step 277, sell step 278) | 999,191,330,275 | 0.999737 | 0.05% | 2 |
| Momentum baseline | 620,892,344,722 | 0.787967 | 21.20% | 440 |

The fallback-only row is the honest eligible minimum: doing nothing but
clearing the ≥1-trade bar costs ~0.12% in fees. This bot beats it by
~0.72% of score on practice — the entire margin comes from the one late
rally episode. Against 1,221 submissions, +0.64% over hold is a thin edge;
no placement is claimed from it.

Split validation (local replay harness mirroring the ledger rules exactly —
same BigInt math; grade-local cannot run a sliced dataset because it
verifies the manifest hash): first half 1,000,000,000,000 (0 trades — the
bot correctly sat out the flat half), second half 1,008,824,947,021
(2 buys, position closed by the end sale). Read the split honestly: the
two halves are NOT independent out-of-sample validation — the second half
contains the same late rally that produces the full-run profit, and the
split replay resets indicator warmup and never triggers the forced exit
(step 278), closing the position by end-sale instead. The first half only
proves the bot avoids chop; it tests no entry or exit, because no trade
happens there. The edge is the late rally only; the first half has no edge
and the bot loses nothing there. That is the honest reading: this bot wins
by not bleeding in chop and riding one confirmed rally, not by a signal
that works everywhere. One episode is one observation, not three — the
entry, the add-on and the exit are a single market call.

## Failure modes in the unseen final window

- **Downtrend / chop:** no entries (or one small losing episode, capped by
  the 2-loss lock); score ≈ 1.0 minus at most ~0.1–0.5%. The fallback trade
  guarantees the ≥1-trade bar.
- **Slow rally that never meets the momentum/ER thresholds:** missed; score
  ≈ 1.0.
- **Sharp reversal after entry:** the 2% trailing stop exits on the next
  open; worst case is roughly a 2% move on ≤50% exposure ≈ 1% of E, plus fees.
- **Gap at the fill open:** fills can gap past the stop; the drawdown lock
  (1.5%) then stops further entries.
