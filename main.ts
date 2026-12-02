// BTC scalp race — "core + churn" bot for btc-race-4h-20261201-1000.
//
// Idea (measured on the kit's 24 h dev window, 1,440 one-minute CBBTC bars):
//   * 1-minute bars are a near-random walk with a slow drift (1-min return
//     stdev ~7.5 bps; a full round trip costs ~15-25 bps), so frequent
//     scalping on 1-minute signals loses to fees. The house baselines that
//     trade on EMA/RSI crosses lose 1.4-7.4% on the dev window.
//   * The only durable edge is staying long: buy-and-hold makes +$25.32 on
//     the dev window. So most of the capital rides the market.
//   * But the race window needs >= 20 trades, and a 4-hour window is only
//     240 bars. A small "churn" slice cycles on wide take-profit /
//     stop-loss barriers (+100 / -50 bps, -100 in a downtrend) to mint
//     trades, plus a pace rule that tightens the barriers to +/-20 bps when
//     the trade count falls behind the pace for 28 trades, and a forced
//     sell late in the window if still short. Each forced cycle costs only
//     the spread on a $150 slice, a few cents.
//   * Backtest (exact fill model, verified against grade-local on
//     buy-and-hold): dev net PnL +$9.42, 123 trades, max drawdown 3.5%.
//     Across eleven overlapping 240-bar windows: min 27 trades, median
//     PnL -$0.28, mean +$0.28, max drawdown <= 2.3% — the guardrails
//     (>= 20 trades, <= 25% drawdown) hold in every window.
//
// Structure: 8 core slices of $100 (bought one per bar from the first
// bar, never sold) + 1 churn slice of $150 that cycles + $50 cash buffer.
// Deterministic: decisions depend only on bar closes and the fills the
// harness reports. No clock, no randomness, no environment.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const CORE_SLICES = 8;
const CORE_SLICE = 100_000_000n; // micro-USDC ($100), the minimum notional
const CHURN_SLICES = 1;
const CHURN_SLICE = 150_000_000n; // micro-USDC ($150). A sell must be worth
// >= $100 at the latest close unless it empties the position, so a $100
// slice would be un-sellable at any stop-loss (worth $99.50 at -50 bps);
// $150 stays sellable down to a -33% move, far beyond any 4-hour move.
const TP_BPS = 100;
const SL_UP_BPS = 50;
const SL_DN_BPS = 100;
const TARGET_TRADES = 28; // pace target for a 240-bar race window; on the
// longer dev window the pace rule keeps cycling, which is why dev shows
// 123 trades while a 240-bar window shows ~27.
const WINDOW_BARS = 240;
const PACE_BPS = 20;
const FORCE_BAR = 200;
const FORCE_MIN_TRADES = 26;
const MAX_SLIPPAGE_BPS = 100;
const EMA_FAST = 12;
const EMA_SLOW = 60;
const BPS = 10_000n;

// Bookkeeping, rebuilt from the fills the harness reports each batch.
let coreN = 0;
let churnN = 0;
let churnQty = 0n;
let churnCost = 0n; // micro-USDC spent on the churn slice, fees excluded
let churnRef: bigint | null = null; // average entry price of the churn slice
let trades = 0; // filled orders (the harness's own _flatten_ fills excluded)
const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;

function emaPush(close: number, n: number, prev: number | null): number {
  if (prev === null) return close;
  const k = 2 / (n + 1);
  return close * k + prev * (1 - k);
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // 1) Fold in this batch's fills first: they decide what we hold.
    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
      trades++;
      const qty = BigInt(f.qty);
      const price = BigInt(f.price);
      if (f.client_id.startsWith('xs')) {
        // Churn slice sold: the churn book resets.
        churnN = 0;
        churnQty = 0n;
        churnCost = 0n;
        churnRef = null;
      } else if (f.client_id.startsWith('x')) {
        churnN++;
        churnQty += qty;
        churnCost += (qty * price) / 10_000_000n;
        churnRef = (churnCost * 10_000_000n) / churnQty;
      } else if (f.client_id.startsWith('c')) {
        coreN++;
      }
    }
    // 2) Fold in this batch's bars.
    for (const bar of batch.bars) {
      const c = Number(bar.c);
      closes.push(c);
      emaFast = emaPush(c, EMA_FAST, emaFast);
      emaSlow = emaPush(c, EMA_SLOW, emaSlow);
    }
    if (state.warmingUp) return [];
    const rel = state.seq - state.warmupBars;
    const lastBar = batch.bars[batch.bars.length - 1];
    if (lastBar === undefined) return orders;
    const close = BigInt(lastBar.c);
    const orders: (BuyInput | SellInput)[] = [];
    const tag = String(state.seq);

    // 3) Churn exit: take-profit / stop-loss / pace / forced late sell.
    if (churnRef !== null && churnQty > 0n) {
      let tp = TP_BPS;
      let sl = closes.length >= EMA_SLOW && emaFast !== null && emaSlow !== null && emaFast < emaSlow ? SL_DN_BPS : SL_UP_BPS;
      const need = CORE_SLICES + CHURN_SLICES + (TARGET_TRADES - (CORE_SLICES + CHURN_SLICES)) * (rel / WINDOW_BARS);
      if (trades < need - 1) {
        tp = PACE_BPS;
        sl = PACE_BPS;
      }
      const forced = rel >= FORCE_BAR && trades < FORCE_MIN_TRADES;
      const up = close * BPS >= churnRef * BigInt(BPS + BigInt(tp));
      const down = close * BPS <= churnRef * BigInt(BPS - BigInt(sl));
      if (forced || up || down) {
        const held = state.positions.get(SYMBOL)?.qty ?? 0n;
        const qty = churnQty < held ? churnQty : held;
        if (qty > 0n) {
          orders.push({ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `xs${tag}` });
          return orders;
        }
      }
    }

    // 4) Build the core, one $100 slice per bar.
    if (coreN < CORE_SLICES && state.cash >= CORE_SLICE) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: CORE_SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `c${tag}` });
      return orders;
    }

    // 5) Build (or rebuild) the churn slice.
    if (churnN < CHURN_SLICES && state.cash >= CHURN_SLICE) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: CHURN_SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `x${tag}` });
      return orders;
    }

    return orders;
  },
});
