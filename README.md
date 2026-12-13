# makefun-pump-6h-replay-dec13

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/jxjxjsj857-alt/makefun-pump-6h-replay-dec13/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/jxjxjsj857-alt/makefun-pump-6h-replay-dec13/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for make.fun's Pump.fun 6h Free Paper
Replay (`pumpfun-replay/v2`). It scalps only broad, strong launches: a coin
whose real reserve is already 12–50 SOL within two slots of creation,
bought by at least ten distinct wallets, with the creator holding a small
share and no single whale dominating the buy flow. One cap-sized order
(1% of real reserve), +7% take profit, −4% stop, a trailing exit for bigger
winners, flat within ~100 slots either way. Small qualifying tickets on a
6-hour pacing schedule keep the 20-coin round-trip guardrail met without
taking the last position slots from a strong launch. Parameters were tuned
on the kit's dev window split into four 6-hour quarters (net +0.239 SOL
summed over the quarters, +0.385 SOL on the full 24-hour dev window, max
drawdown ~1.5%). No clock, no randomness, no network.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/replay/v2` on stdin/stdout (hello / batch / reply),
using the vendored make.fun bot shim in `vendor/makefun-bot.ts`. The
strategy lives in `strategy.ts` with all parameters in one object.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
