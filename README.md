# BTC Ledger bot — "BTC Ledger: Trade 14 Assets, Keep the Most BTC"

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/irfanaguswahyudi/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/irfanaguswahyudi/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Single-asset trend rider, drawdown-first. See `STRATEGY.md` for the full
design. Practice score (grade-local): **1,006,375,907,572 pBTC**
(final 1.013947 BTC, worst drawdown 0.75%, 3 trades) vs hold 1,000,000,000,000,
fallback-only 999,191,330,275, and momentum 620,892,344,722. Honest read:
the +0.64% over hold comes from ONE late-rally episode (belah-2); belah-1
was flat with 0 trades. No placement is claimed from dev numbers.

## Run

```sh
# needs Node 22+ (erasable TypeScript, no dependencies)
node main.ts < candles.ndjson   # reads JSON lines on stdin, one decision per line on stdout
```

## Test (seconds)

```sh
KIT=~/workspace/makefun-bounty/kits/u-elha-btc-ledger/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4-kit
cd "$KIT" && node cli/makefun.mjs grade-local --kit . --bot <path-to-this-folder> --driver process
```

Expected: `score 1006375907572 pBTC`, `final BTC 1013946920719 pBTC`,
`worst drawdown 7466 millionths`, `3 trades`, `0 of 864 decisions rejected`,
two executions reproduced byte for byte (deterministic).

## Files

- `main.ts` — the bot (only file that runs).
- `STRATEGY.md` — how it decides.
- `TEST_RESULTS.md` — measured results (grade-local + split validation).
- `LICENSE` — MIT.
