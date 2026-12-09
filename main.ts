// BTC Ledger bot: drawdown-first single-asset trend rider.
//
// Idea: the practice window is flat-and-choppy for 144 steps, then trends up.
// Chasing every 15-minute wiggle loses the 0.3% fee twice over (median candle
// body ~0.2%), so this bot stays in cash unless a strong multi-candle trend
// is confirmed, enters with the minimum 20% tranche, adds 20% once only after
// the move proves itself, and exits on a trailing stop / trend break. In a
// downtrend or chop it simply stays in cash: score ~1.0 beats a slow bleed.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON line in per candle, one JSON
// decision out, assets in ETH, SOL, RAY order. Prices are integer strings in
// pBTC per unit. All ledger arithmetic is BigInt; indicators use floats on
// price ratios only. Fully deterministic: no Date, no Math.random.
//
// Fill inference: the engine never reports fills. An order decided on a
// candle closing at t fills at the open of the asset's next candle, i.e. on
// the line closing at exactly t + 15 minutes. The bot tracks its own cash and
// quantities and reconciles each pending order when that next line arrives
// (or drops it when the next line is later than t + 15 min: no candle, the
// order was rejected). Total holdings E is estimated the same way the engine
// defines it: cash + every position at its latest close.

const STEP_MS = 15 * 60_000;
const START_PBTC = 1000000000000n;
const QTY_SCALE = 1000000000000n; // quantities in 10^-12 units
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;
const HOLD = '{"action":"hold"}\n';
const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (q: bigint, p: bigint): bigint => (q * p) / QTY_SCALE;

// ---- Tunable parameters (defaults from the design brief) ----
const P = {
  warmupSteps: 64, // no entry before 64 candles seen
  lastEntryStep: 270, // 0-based; strategy entries stop here so a fill still has room before the forced exit
  fallbackStartStep: 271, // fallback (minimum-trade) attempts run 271..286
  fallbackLastStep: 286, // an order decided later than this can never fill
  forceExitStep: 278, // 0-based: from here, exit any position, no strategy entries
  firstPct: 20,
  addOnPct: 20,
  maxWeightPct: 50, // exit in full if the position reaches 50% of E
  minR24: 0.015, minR24PerA: 3.0,
  minR8: 0.005, minR8PerA: 1.0,
  minEma24Slope: 0.0015, minEma24SlopePerA: 0.4,
  minER24: 0.30,
  // No minA floor: a smooth trend (+0.1%/candle, a ~ 0.001) is exactly the
  // low-drawdown regime this score rewards; requiring volatility to be
  // high enough would reject it. Return hurdles + ER + stop carry the risk.
  maxA: 0.0085,
  breakoutBuf: 0.0005,
  maxBodyPerA: 1.5,
  maxEma8Dist: 0.008, maxEma8DistPerA: 2.0,
  addOnMinGain: 0.01, addOnMinGainPerA: 2.0,
  addOnMinCandles: 4,
  stopWidth: 0.02, stopWidthPerA: 4.0,
  timeExitCandles: 16,
  timeExitMinGain: 0.008, timeExitMinGainPerA: 1.5,
  emaBelow: 0.999, // close below EMA24 * 0.999 exits
  winCooldown: 16,
  loseCooldown: 32,
  globalCooldown: 4,
  maxDrawdown: 0.015, // 1.5% portfolio drawdown locks entries
  maxEpisodes: 3,
  maxLosingEpisodes: 2,
};

interface Candle {
  o: bigint; h: bigint; l: bigint; c: bigint;
}

interface AssetState {
  closes: number[]; // close prices as floats (pBTC), oldest first, capped
  opens: number[];
  ema8: number; // current EMA8 of close
  ema24: number; // current EMA24 of close
  ema24Hist: number[]; // EMA24 history (for 6-candle slope)
  atr: number; // SMA14 of |log return| (realized volatility `a`)
  trHist: number[];
  baseStreak: number; // consecutive closes where base trend conditions hold
  cooldownUntil: number; // step index; no entry before this step
  lastT: number; // close time of this asset's latest line (-1: none yet)
  consec: number; // consecutive closes with no gap (1: first line / after a gap)
  // position / order bookkeeping
  qty: bigint;
  pending: { side: 'buy' | 'sell'; t: number; spend: bigint; qty: bigint; fallback?: boolean } | null;
  // episode (active position) bookkeeping
  active: boolean;
  firstFillPrice: number; // open at which the first tranche filled
  firstFillStep: number;
  entryA: number;
  vwap: number; // volume-weighted fill price of the position
  totalSpend: bigint; // episode cash out (buys)
  totalProceeds: bigint; // episode cash in (sells)
  peakClose: number; // highest close since first fill
  madeNewHigh: boolean; // this close strictly beat the previous peak
  fallbackEpisode: boolean; // position came from the fallback trade: no edge thesis, exit fast
  lastProgressStep: number; // step of the last new high since first fill (time-exit clock)
  stop: number; // trailing stop price (float pBTC)
  added: boolean;
  lastClose: number;
  lastCloseB: bigint; // latest close as exact BigInt (for E valuation)
}

function newAssetState(): AssetState {
  return {
    closes: [], opens: [],
    ema8: 0, ema24: 0, ema24Hist: [], atr: 0, trHist: [],
    baseStreak: 0, cooldownUntil: 0, lastT: -1, consec: 0,
    qty: 0n, pending: null,
    active: false, firstFillPrice: 0, firstFillStep: 0, entryA: 0,
    vwap: 0, totalSpend: 0n, totalProceeds: 0n,
    peakClose: 0, madeNewHigh: false, fallbackEpisode: false, lastProgressStep: 0, stop: 0, added: false, lastClose: 0, lastCloseB: 0n,
  };
}

const states = new Map<Asset, AssetState>();
for (const a of ASSETS) states.set(a, newAssetState());

let cash = START_PBTC;
let stepIdx = -1; // 0-based step index derived from time, not line count
let t0 = -1; // close time of the first line (step 0)
let activeAsset: Asset | null = null; // asset with a live position or pending buy
let pendingAsset: Asset | null = null;
let globalCooldownUntil = 0;
let riskLocked = false;
let episodes = 0;
let losingEpisodes = 0;
let filledTrades = 0;
let equityPeak = START_PBTC;

// Total holdings estimate E (cash + positions at latest closes, exact BigInt).
function estimateE(): bigint {
  let e = cash;
  for (const a of ASSETS) {
    const s = states.get(a)!;
    if (s.qty > 0n && s.lastCloseB > 0n) e += valueOf(s.qty, s.lastCloseB);
  }
  return e;
}

function noteEquity(e: bigint): void {
  if (e > equityPeak) equityPeak = e;
  // Drawdown vs peak, compared without floats: (peak - e) / peak >= maxDrawdown.
  // This is a TRIGGER that stops new entries, not a bound on losses.
  if ((equityPeak - e) * 10000n >= equityPeak * BigInt(Math.round(P.maxDrawdown * 10000))) riskLocked = true;
}

// --- Indicator helpers (floats, ratios only) ---
function logRet(a: number, b: number): number {
  return Math.log(a / b);
}

// Base trend conditions for one asset at the current close. Returns the
// volatility `a` as well, so callers can reuse it.
function baseConditions(s: AssetState): { ok: boolean; a: number; r24: number; r8: number; er24: number } {
  const n = s.closes.length;
  const c = s.closes[n - 1];
  const a = s.atr;
  let r24 = 0, r8 = 0, er24 = 0;
  if (n >= 25) {
    r24 = c / s.closes[n - 25] - 1;
    const num = Math.abs(logRet(c, s.closes[n - 25]));
    let den = 0;
    for (let i = n - 24; i < n; i++) den += Math.abs(logRet(s.closes[i], s.closes[i - 1]));
    er24 = den > 0 ? num / den : 0;
  }
  if (n >= 9) r8 = c / s.closes[n - 9] - 1;
  const ema24Ago = s.ema24Hist.length >= 7 ? s.ema24Hist[s.ema24Hist.length - 7] : 0;
  const slope = ema24Ago > 0 ? s.ema24 / ema24Ago - 1 : -1;
  // Consecutive history: after a gap the stored closes/EMAs span a longer
  // wall-clock span than 24×15 min, so R24/slope/ER would mix pre-gap and
  // post-gap regimes. Require 25 CONSECUTIVE closes for a trend read.
  const ok =
    n >= 25 && s.consec >= 25 &&
    c > s.ema8 && s.ema8 > s.ema24 &&
    slope >= Math.max(P.minEma24Slope, P.minEma24SlopePerA * a) &&
    r24 >= Math.max(P.minR24, P.minR24PerA * a) &&
    r8 >= Math.max(P.minR8, P.minR8PerA * a) &&
    er24 >= P.minER24 &&
    a <= P.maxA;
  return { ok, a, r24, r8, er24 };
}

// Extra signal filters on the current candle (anti-chase + breakout).
// Breakout is measured against the highest CLOSE of the previous 24
// candles, not the highest high: the quoted highs are widened ratios
// (asset high over BTC low), so a high-based breakout would trigger on
// ratio noise rather than on closes the engine actually fills/marks at.
function signalFilters(s: AssetState, base: { a: number }): boolean {
  const n = s.closes.length;
  const c = s.closes[n - 1];
  const o = s.opens[n - 1];
  let highestPrev = 0;
  for (let i = Math.max(0, n - 25); i < n - 1; i++) if (s.closes[i] > highestPrev) highestPrev = s.closes[i];
  const r1 = c / o - 1;
  return (
    c > highestPrev * (1 + P.breakoutBuf) &&
    Math.abs(r1) <= P.maxBodyPerA * base.a &&
    c / s.ema8 - 1 <= Math.max(P.maxEma8Dist, P.maxEma8DistPerA * base.a)
  );
}

// Cross-asset confirmation: a real regime move shows in more than one asset
// (practice cross-correlations 0.49-0.78). A single asset's wiggle while the
// others are flat is a false breakout: require at least one other asset to
// satisfy the base trend conditions on its latest candle. Freshness: a peer
// whose latest candle is older than two steps (30 min) does not count —
// after a gap its stale bullish reading must not confirm an entry.
function crossConfirmed(a: Asset, tt: number): boolean {
  for (const x of ASSETS) {
    if (x === a) continue;
    const sx = states.get(x)!;
    if (sx.lastT < 0 || tt - sx.lastT > 2 * STEP_MS) continue;
    if (baseConditions(sx).ok) return true;
  }
  return false;
}

function positionWeight(a: Asset, e: bigint): number {
  const s = states.get(a)!;
  if (s.qty === 0n || e === 0n) return 0;
  const v = valueOf(s.qty, s.lastCloseB);
  return Number(v) / Number(e);
}

// Apply a fill that happened at this candle's open.
function applyFill(a: Asset, cd: Candle): void {
  const s = states.get(a)!;
  const p = s.pending;
  if (!p) return;
  s.pending = null;
  if (pendingAsset === a) pendingAsset = null;
  if (p.side === 'buy') {
    const q = (afterFee(p.spend) * QTY_SCALE) / cd.o;
    if (q === 0n) {
      // Rejected at fill (zero quantity): no cash moves; drop the episode.
      if (activeAsset === a && !s.active) activeAsset = null;
      return;
    }
    cash -= p.spend;
    s.qty += q;
    filledTrades++;
    const fillPrice = Number(cd.o);
    if (!s.active) {
      // First tranche filled: open the episode.
      s.active = true;
      activeAsset = a;
      s.fallbackEpisode = p.fallback === true;
      s.firstFillPrice = fillPrice;
      s.firstFillStep = stepIdx;
      s.entryA = s.atr;
      s.vwap = fillPrice;
      s.totalSpend = p.spend;
      s.totalProceeds = 0n;
      s.peakClose = fillPrice;
      s.lastProgressStep = stepIdx;
      const width = Math.max(P.stopWidth, P.stopWidthPerA * s.entryA);
      s.stop = fillPrice * (1 - width);
      s.added = false;
    } else {
      // Add-on filled: update VWAP and lift the stop.
      const oldQty = s.qty - q;
      s.vwap = (Number(oldQty) * s.vwap + Number(q) * fillPrice) / Number(s.qty);
      s.totalSpend += p.spend;
      const width = Math.max(P.stopWidth, P.stopWidthPerA * s.entryA);
      s.stop = Math.max(s.stop, s.vwap * (1 - width));
      s.added = true;
    }
  } else {
    // Sell fill: proceeds at this candle's open, fee taken.
    const gross = valueOf(p.qty, cd.o);
    const proceeds = afterFee(gross);
    cash += proceeds;
    s.qty -= p.qty;
    filledTrades++;
    s.totalProceeds += proceeds;
    if (s.qty === 0n && s.active) closeEpisode(a, true);
  }
}

// A pending order whose asset's next line is later than t + 15 min never
// filled (no candle): drop it. A rejected buy leaves nothing; a rejected
// sell leaves the position (and episode) intact.
function dropPending(a: Asset): void {
  const s = states.get(a)!;
  if (!s.pending) return;
  const wasBuy = s.pending.side === 'buy';
  s.pending = null;
  if (pendingAsset === a) pendingAsset = null;
  if (wasBuy && activeAsset === a && !s.active) activeAsset = null;
}

function closeEpisode(a: Asset, filled: boolean): void {
  const s = states.get(a)!;
  if (!s.active) return;
  s.active = false;
  s.fallbackEpisode = false;
  if (activeAsset === a) activeAsset = null;
  if (!filled) return;
  episodes++;
  const net = s.totalProceeds - s.totalSpend;
  // Net is measured in pBTC of cash flows; a losing episode also counts the
  // position having been sold, so proceeds vs spend is the whole story.
  if (net < 0n) losingEpisodes++;
  const cd = net < 0n ? P.loseCooldown : P.winCooldown;
  s.cooldownUntil = stepIdx + cd;
  globalCooldownUntil = stepIdx + P.globalCooldown;
  if (episodes >= P.maxEpisodes || losingEpisodes >= P.maxLosingEpisodes) riskLocked = true;
}

// Update indicators with the just-closed candle.
function updateIndicators(s: AssetState, cd: Candle): void {
  const o = Number(cd.o), c = Number(cd.c);
  const prevClose = s.closes.length > 0 ? s.closes[s.closes.length - 1] : c;
  s.opens.push(o); s.closes.push(c);
  if (s.closes.length > 64) { s.opens.shift(); s.closes.shift(); }
  if (s.ema8 === 0) { s.ema8 = c; s.ema24 = c; }
  else {
    const k8 = 2 / (8 + 1), k24 = 2 / (24 + 1);
    s.ema8 = c * k8 + s.ema8 * (1 - k8);
    s.ema24 = c * k24 + s.ema24 * (1 - k24);
  }
  s.ema24Hist.push(s.ema24);
  if (s.ema24Hist.length > 32) s.ema24Hist.shift();
  // Volatility `a`: SMA14 of |log return| of closes. NOTE: the quoted high/low
  // are widened ratios (asset high over BTC low and vice versa), so a true
  // range built from them overstates volatility 3-6x and would block every
  // signal exactly when a trend arrives. Close-to-close moves are the honest
  // measure here.
  const tr = Math.abs(Math.log(c / prevClose));
  s.trHist.push(tr);
  if (s.trHist.length > 14) s.trHist.shift();
  s.atr = s.trHist.reduce((x, y) => x + y, 0) / s.trHist.length;
  s.lastClose = c;
  s.lastCloseB = cd.c;
  // Trailing stop / peak follow the close while positioned. The time-exit
  // clock is the last NEW HIGH, not the best gain ever: a position that
  // peaked long ago and then goes flat must still time out.
  if (s.active) {
    s.madeNewHigh = c > s.peakClose;
    if (c > s.peakClose) { s.peakClose = c; s.lastProgressStep = stepIdx; }
    const width = Math.max(P.stopWidth, P.stopWidthPerA * s.atr);
    s.stop = Math.max(s.stop, s.peakClose * (1 - width));
  }
}

// Sell the whole position (the engine caps a sell at what is held).
// Never issue on the last step (287): an order there can never fill, and
// the engine's end-sale closes the position anyway.
function sellAll(a: Asset, s: AssetState, cd: Candle, e: bigint, tt: number): string | null {
  if (stepIdx > P.fallbackLastStep) return null;
  const q = (e * QTY_SCALE) / cd.c;
  const sellQty = q >= s.qty ? s.qty : q;
  if (sellQty <= 0n) return null;
  s.pending = { side: 'sell', t: tt, spend: 0n, qty: sellQty };
  pendingAsset = a;
  return '{"action":"sell","pct":100}\n';
}

// Simulate the equity if the (enlarged) position were liquidated at the
// trailing stop right after this buy fills, and check the resulting
// drawdown from the equity peak stays within maxDrawdown. Exact BigInt:
// the buy leg pays the 0.3% fee (afterFee on the spend) and the exit leg
// pays it again on the liquidated value — fee on the LOSS alone would
// understate the risk. The stop price is floored (conservative: a lower
// liquidation price). The fill is assumed at the current close; a gap on
// the fill open can still overshoot — the stop is not a guarantee.
function stopOutWithinBudget(spend: bigint, qtyAfter: bigint, stopB: bigint): boolean {
  const equityAtStop = cash - spend + afterFee(valueOf(qtyAfter, stopB));
  if (equityAtStop >= equityPeak) return true;
  return (equityPeak - equityAtStop) * 10000n <= equityPeak * BigInt(Math.round(P.maxDrawdown * 10000));
}

function decide(line: string): string {
  let msg: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try { msg = JSON.parse(line); } catch { return HOLD; }
  if (msg === null || typeof msg !== 'object') return HOLD;
  const { asset, t, open, high, low, close } = msg;
  if (typeof asset !== 'string' || !ASSETS.includes(asset as Asset) || !Number.isSafeInteger(t) ||
      typeof open !== 'string' || typeof high !== 'string' || typeof low !== 'string' || typeof close !== 'string' ||
      !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(high) ||
      !/^[0-9]{1,20}$/.test(low) || !/^[0-9]{1,20}$/.test(close)) return HOLD;
  const a = asset as Asset;
  const s = states.get(a)!;
  const cd: Candle = { o: BigInt(open), h: BigInt(high), l: BigInt(low), c: BigInt(close) };
  // A zero price would divide by zero (BigInt) in fill/sell math and poison
  // indicators with Infinity/NaN: treat the line as unreadable. Checked
  // numerically ("00" parses to 0 too); the engine never sends one (quoted
  // candles require all prices > 0).
  if (cd.o <= 0n || cd.h <= 0n || cd.l <= 0n || cd.c <= 0n) return HOLD;
  const tt = t as number;

  // Step index from wall-clock time, not from counting lines: a gap (an
  // asset, or a whole step, with no candle) must not shift warmup, cooldown,
  // time-exit, forced-exit or the fallback step.
  if (t0 < 0) { t0 = tt; stepIdx = 0; }
  else {
    const derived = Math.floor((tt - t0) / STEP_MS);
    if (derived > stepIdx) stepIdx = derived;
  }

  // Freshness: a gap breaks the consecutive-close chain, so a streak built
  // before the gap must not confirm an entry after it. R24/EMA history
  // spans observations, not wall time, after a gap — the streak reset is
  // what keeps the two-close confirmation honest. The consecutive-close
  // counter restarts at 1, so trend reads need 25 fresh consecutive closes
  // after any gap (baseConditions enforces s.consec >= 25).
  if (s.lastT >= 0 && tt - s.lastT > STEP_MS) { s.baseStreak = 0; s.consec = 1; }
  else if (s.lastT < 0) s.consec = 1;
  else s.consec++;
  s.lastT = tt;

  // Global pending sweep: a pending order whose fill step has passed for ANY
  // asset (its candle never came) is dropped now, so a missing candle cannot
  // lock pendingAsset and block all later entries. Slot-aware: with the
  // fixed ETH -> SOL -> RAY order, the arrival of a later asset's line at
  // the fill timestamp already proves the earlier asset's slot passed —
  // waiting for `tt > due` would keep a dead pending alive for a whole
  // extra step and can starve the fallback retry loop (see TEST_RESULTS §6,
  // test D: ETH missing on even steps 272..286 while SOL/RAY are complete).
  for (const x of ASSETS) {
    if (x === a) continue;
    const sx = states.get(x)!;
    if (sx.pending !== null) {
      const due = sx.pending.t + STEP_MS;
      const slotPassed = tt === due && ASSETS.indexOf(x) < ASSETS.indexOf(a);
      if (tt > due || slotPassed) dropPending(x);
    }
  }

  // 1. Reconcile the pending order for this asset.
  if (s.pending !== null) {
    if (tt === s.pending.t + STEP_MS) applyFill(a, cd);
    else if (tt > s.pending.t + STEP_MS) dropPending(a);
  }

  // 2. Indicators + equity.
  updateIndicators(s, cd);
  const e = estimateE();
  noteEquity(e);

  // Keep the consecutive-close streak honest even while entries are blocked
  // (another asset active, cooldown, risk lock, warmup): a streak must count
  // consecutive closes, so it is maintained on every line for an asset with
  // no live position instead of only on lines that reach the entry check.
  // (The entry check below reuses this streak and must not increment it again.)
  if (!s.active) {
    s.baseStreak = baseConditions(s).ok ? s.baseStreak + 1 : 0;
  }

  // 3. Risk lock state.
  if (episodes >= P.maxEpisodes || losingEpisodes >= P.maxLosingEpisodes) riskLocked = true;

  // 4. Fallback trade (minimum-trade bar) as a retry state machine, BEFORE
  // the forced-exit window — PINNED TO ONE FIXED ASSET (ETH, first in
  // stream order). If nothing ever filled, buy 20% of ETH on EVERY
  // available ETH line from step 271 to 286 until a fill is inferred; the
  // obligation is done only on an inferred fill, never on merely issuing.
  // Proof of the bar under the rules' missing-candle tolerance (an asset
  // with >5 missing candles in 288 ungrades the window): steps 271..287
  // hold 17 ETH slots, at most 5 can be missing, so >=12 are present and
  // must contain a consecutive pair — retrying on every ETH line fills on
  // the first such pair. Rotating the pick across assets breaks this:
  // RAY is last in order, so a RAY pending has no later line in its fill
  // step to prove the slot passed, and a rotating pattern of missing fill
  // candles can starve 12 retries with only 4 missing candles per asset
  // (regression test F). A pending strategy buy blocks fallback here: if
  // it fills, the bar is met; if it is dropped, a later step retries.
  if (filledTrades === 0 && stepIdx >= P.fallbackStartStep && stepIdx <= P.fallbackLastStep &&
      !s.active && s.pending === null && activeAsset === null && pendingAsset === null &&
      a === 'ETH') {
    const spend = (e * BigInt(P.firstPct)) / 100n;
    if (spend > 0n && spend <= cash) {
      s.pending = { side: 'buy', t: tt, spend, qty: 0n, fallback: true };
      pendingAsset = a;
      return `{"action":"buy","pct":${P.firstPct}}\n`;
    }
    return HOLD;
  }

  // 5. Forced exit window: sell any position, never enter.
  if (stepIdx >= P.forceExitStep) {
    if (s.active && s.pending === null && s.qty > 0n) {
      const out = sellAll(a, s, cd, e, tt);
      if (out !== null) return out;
    }
    return HOLD;
  }

  // 6. If this asset holds a position, manage it (exit / add-on).
  if (s.active) {
    if (s.pending !== null) return HOLD;
    // Fallback episodes carry no edge thesis: exit at the first decision
    // opportunity after the fill (fills next open, ~2 candles of exposure),
    // instead of riding to the forced exit ~7 candles later.
    if (s.fallbackEpisode) {
      const out = sellAll(a, s, cd, e, tt);
      if (out !== null) return out;
      return HOLD;
    }
    const c = s.lastClose;
    const base = baseConditions(s);
    s.baseStreak = base.ok ? s.baseStreak + 1 : 0;
    // Time exit: 16 candles since the last NEW HIGH with the episode's NET
    // gain still below the threshold — net liquidation value (proceeds +
    // after-fee value of the position, less total spend), not the gain vs
    // the first tranche alone: after an add-on the first tranche can look
    // profitable while the episode as a whole is flat or losing.
    const liqValue = s.totalProceeds + afterFee(valueOf(s.qty, cd.c));
    const netGain = s.totalSpend > 0n ? Number(liqValue - s.totalSpend) / Number(s.totalSpend) : 0;
    const timeExit = stepIdx - s.lastProgressStep >= P.timeExitCandles &&
      netGain < Math.max(P.timeExitMinGain, P.timeExitMinGainPerA * s.entryA);
    const emaBreak = c < s.ema24 * P.emaBelow;
    const weight = positionWeight(a, e);
    // Note: no exit on "closes below EMA8" — in a rally EMA8 wiggles with
    // every 1% dip and exits the ride early (practice: it fired at step 255
    // one candle after the trailing stop had already held). The trailing
    // stop and the EMA24 trend-break below are the exit guards.
    const shouldExit =
      c <= s.stop || emaBreak || timeExit || weight >= P.maxWeightPct / 100 || riskLocked;
    if (shouldExit) {
      const out = sellAll(a, s, cd, e, tt);
      if (out !== null) return out;
      return HOLD;
    }
    // Add-on: one 20% tranche, only after confirmation — and only while a
    // strategy entry is still allowed, so a late add-on cannot fill one
    // candle before the forced exit sells it again (a wasted round trip).
    // Strict new high (close strictly above the prior peak, not a retest
    // of it). No anti-chase body/EMA8-distance check on the add-on: tested
    // (ablation, grade-local) it delayed the practice add-on and cost
    // -0.13% of score — in a confirmed rally the close sitting far above
    // EMA8 is normal, not chasing; the first entry keeps the anti-chase.
    if (!s.added && stepIdx <= P.lastEntryStep && stepIdx - s.firstFillStep >= P.addOnMinCandles) {
      const newHigh = s.madeNewHigh;
      const gainOk = c / s.firstFillPrice - 1 >= Math.max(P.addOnMinGain, P.addOnMinGainPerA * s.atr);
      const weightAfter = weight + P.addOnPct / 100;
      if (base.ok && s.baseStreak >= 2 && newHigh && gainOk && weightAfter <= P.maxWeightPct / 100) {
        const spend = (e * BigInt(P.addOnPct)) / 100n;
        // Risk budget (exact BigInt simulation): the add-on must not put
        // the drawdown from the equity peak past maxDrawdown if the whole
        // enlarged position is liquidated at the trailing stop right after
        // the buy fills — both legs' 0.3% fees included. If even the
        // minimum 20% tranche breaches the budget, skip the add-on.
        const qAdd = (afterFee(spend) * QTY_SCALE) / cd.c;
        const stopB = BigInt(Math.max(0, Math.floor(s.stop)));
        if (spend <= cash && stopOutWithinBudget(spend, s.qty + qAdd, stopB)) {
          s.pending = { side: 'buy', t: tt, spend, qty: 0n };
          pendingAsset = a;
          return `{"action":"buy","pct":${P.addOnPct}}\n`;
        }
      }
    }
    return HOLD;
  }

  // 7. No position here: only one asset may be active/pending at a time.
  if (activeAsset !== null || pendingAsset !== null) return HOLD;
  if (s.pending !== null) return HOLD;

  // 8. Entry: warmup, cooldowns, lock, then two-close confirmed base trend
  // plus this candle's breakout / anti-chase filters.
  if (stepIdx < P.warmupSteps || stepIdx > P.lastEntryStep) return HOLD;
  if (riskLocked) return HOLD;
  if (stepIdx < s.cooldownUntil || stepIdx < globalCooldownUntil) return HOLD;
  const base = baseConditions(s);
  if (!base.ok || s.baseStreak < 2) return HOLD;
  if (!signalFilters(s, base)) return HOLD;
  if (!crossConfirmed(a, tt)) return HOLD;
  const spend = (e * BigInt(P.firstPct)) / 100n;
  if (spend <= 0n || spend > cash) return HOLD;
  // Same stop-out budget check as the add-on: a first tranche must not put
  // the drawdown from the equity peak past maxDrawdown if it is liquidated
  // at its (would-be) trailing stop right after filling. The stop is
  // estimated from the current close and volatility, as the fill will set it.
  const width = Math.max(P.stopWidth, P.stopWidthPerA * s.atr);
  const qBuy = (afterFee(spend) * QTY_SCALE) / cd.c;
  const stopB = BigInt(Math.max(0, Math.floor(s.lastClose * (1 - width))));
  if (!stopOutWithinBudget(spend, qBuy, stopB)) return HOLD;
  s.pending = { side: 'buy', t: tt, spend, qty: 0n };
  pendingAsset = a;
  return `{"action":"buy","pct":${P.firstPct}}\n`;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
