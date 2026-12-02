# btc-scalp-4h-bot

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/c/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/feralberry6216-design/btc-scalp-4h-bot/rank.svg)](https://make.fun/c/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/feralberry6216-design/btc-scalp-4h-bot/reward.svg)](https://make.fun/c/btc-race-4h-20261201-1000)

A trading bot for the [BTC scalp race on 1-minute bars](https://make.fun/c/btc-race-4h-20261201-1000)
competition on [make.fun](https://make.fun): it trades Coinbase Wrapped BTC
(CBBTC) against USDC, one closed 1-minute bar at a time, in a 4-hour live
race. It starts with 1,000 USDC of paper money.

## Strategy

1-minute bars are a near-random walk with a slow drift (1-minute return
stdev ~7.5 bps; a full round trip costs ~15–25 bps in fees, slippage and
price impact), so scalping on 1-minute signals loses to fees — the kit's
EMA/RSI baseline bots lose 1.4–7.4% on the dev window. The durable edge is
staying long: buy-and-hold makes +$25.32 on the dev window.

So the bot splits its capital:

- **Core — 8 slices of $100 ($800).** Bought one per bar from the first bar
  and never sold. Rides whatever the market does.
- **Churn — 1 slice of $150.** Cycles on wide barriers (take-profit +100
  bps, stop-loss −50 bps, −100 bps in a downtrend) to mint the trades the
  race window requires (≥ 20), plus a pace rule that tightens the barriers
  to ±20 bps when the trade count falls behind the pace for 28 trades, and
  a forced sell late in the window if still short.
- **Cash buffer — $50.**

Everything is deterministic: decisions depend only on bar closes and the
fills the harness reports. No clock, no randomness, no environment.

## Measured on the dev window (kit local grade, process driver)

| | net PnL | trades | max drawdown |
|---|---:|---:|---:|
| dev window (1,440 bars) | +$9.42 | 123 | 3.5% |
| 240-bar windows (11 overlapping) | median −$0.28, mean +$0.28 | min 27 | ≤ 2.3% |

The guardrails (≥ 20 trades, ≤ 25% drawdown) hold in every 240-bar window
tested, and the dev grade is above $0, so the entry races.

## Layout

- `main.ts` — the bot (Node 22, standard library only; run as
  `node /bot/main.ts`). Speaks `agent-fun/bars-replay/v1` on stdin/stdout.
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  `sdk/makefun-bars.ts` protocol shim.
- `LICENSE` — MIT. `.makefun/owner.json` — the payout wallet claim file.

## Run it locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```
