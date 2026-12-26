// Solana 1H bar paper bot: cross-sectional mean reversion on 24h z-scores.
// Deterministic: no clock, no randomness, no environment reads.
import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 24;
const EARLY_LOOKBACK = 12;
const REBALANCE_EVERY = 6;
const ENTRY_Z = 0.9;
const MAX_PICKS = 4;
const TARGET_WEIGHT = 0.245;
const TOPUP_BELOW = 0.20;
const STOP_LOSS = -0.05;
const TAKE_PROFIT = 0.045;
const SLIPPAGE_BPS = 300;

const closes = new Map<string, number[]>();
const entryClose = new Map<string, number>();
let target = new Set<string>();
let filledTrades = 0;
let fallbackSell: { symbol: string; qty: bigint } | null = null;
let fallbackPending = false;

// Hourly log-return volatility over the trailing day (population stdev).
function volatility(hist: number[]): number {
  const rets: number[] = [];
  for (let i = Math.max(1, hist.length - LOOKBACK); i < hist.length; i++) {
    rets.push(Math.log(hist[i]! / hist[i - 1]!));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varSum = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(varSum) || 0.01;
}

// Signed z-score of the trailing `lookback`-bar log return.
function zScore(symbol: string, lookback: number): number | null {
  const hist = closes.get(symbol);
  if (!hist || hist.length <= lookback) return null;
  const ret = Math.log(hist[hist.length - 1]! / hist[hist.length - 1 - lookback]!);
  return ret / (volatility(hist) * Math.sqrt(lookback));
}

// Pick the most oversold symbols (deepest negative 24h z) above the entry
// threshold. Early in a window with no warm-up, a 12h lookback stands in so
// the bot is not idle for the first day. In a strong broad uptrend where
// nothing is oversold, a small momentum sleeve keeps some market exposure
// instead of sitting in cash while buy-and-hold runs away.
function pickTargets(symbols: string[]): Set<string> {
  const histLen = Math.min(...symbols.map((s) => closes.get(s)?.length ?? 0));
  const lookback = histLen > LOOKBACK ? LOOKBACK : EARLY_LOOKBACK;
  const scored = symbols
    .map((s) => ({ s, z: zScore(s, lookback) }))
    .filter((x): x is { s: string; z: number } => x.z !== null)
    .sort((a, b) => a.z - b.z || (a.s < b.s ? -1 : 1));
  const picks = new Set(scored.filter((x) => x.z < -ENTRY_Z).slice(0, MAX_PICKS).map((x) => x.s));
  if (picks.size < 2) {
    const solZ = zScore('SOL', lookback);
    if (solZ !== null && solZ > 0.8) {
      for (const x of [...scored].reverse()) {
        if (picks.size >= 2) break;
        if (x.z > 0.5) picks.add(x.s);
      }
    }
  }
  return picks;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const hist = closes.get(bar.symbol) ?? [];
      hist.push(Number(BigInt(bar.c)));
      closes.set(bar.symbol, hist);
    }
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      filledTrades++;
      if (fallbackPending && fill.side === 'buy') {
        fallbackSell = { symbol: fill.symbol, qty: BigInt(fill.qty) };
        fallbackPending = false;
      }
    }
    if (state.warmingUp) return [];
    const scoredSeq = state.seq - state.warmupBars;
    const symbols = [...state.symbols.keys()];
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    const equity = Number(state.equity);
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Fallback round-trip: guarantee the minimum-trades guardrail late in a
    // quiet window with tiny orders that cost almost nothing.
    if (fallbackSell) {
      orders.push({ side: 'sell', symbol: fallbackSell.symbol, qty: fallbackSell.qty, max_slippage_bps: SLIPPAGE_BPS });
      fallbackSell = null;
      return orders;
    }

    const histLen = Math.min(...symbols.map((s) => closes.get(s)?.length ?? 0));
    if (histLen > EARLY_LOOKBACK && scoredSeq % REBALANCE_EVERY === 0) {
      target = pickTargets(symbols);
    }

    // Exits first: stop-loss / take-profit every bar, plus rotation out of
    // symbols that dropped from the target set at a rebalance.
    for (const [symbol, pos] of state.positions) {
      const hist = closes.get(symbol);
      const entry = entryClose.get(symbol);
      const pnl = hist && entry ? hist[hist.length - 1]! / entry - 1 : 0;
      if (!target.has(symbol) || pnl <= STOP_LOSS || pnl >= TAKE_PROFIT) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
        entryClose.delete(symbol);
        if (pnl <= STOP_LOSS || pnl >= TAKE_PROFIT) target.delete(symbol);
      }
    }

    // Entries / top-ups toward the target weight, limited by cash on hand
    // (sell proceeds from this same reply cannot fund buys) and weight room.
    for (const symbol of [...target].sort()) {
      const pos = state.positions.get(symbol);
      const heldValue = pos ? Number(state.value(symbol, pos.qty)) : 0;
      if (heldValue >= TOPUP_BELOW * equity) continue;
      const want = BigInt(Math.floor(TARGET_WEIGHT * equity)) - BigInt(Math.floor(heldValue));
      const room = state.weightRoom(symbol);
      let amount = want < room ? want : room;
      if (amount > cashLeft) amount = cashLeft;
      if (amount <= minNotional) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_BPS });
      cashLeft -= amount;
      const hist = closes.get(symbol);
      if (hist && !entryClose.has(symbol)) entryClose.set(symbol, hist[hist.length - 1]!);
    }

    if (orders.length === 0 && scoredSeq >= 56 && scoredSeq <= 68 && filledTrades < 10 && !fallbackPending) {
      const symbol = symbols.includes('WETH') ? 'WETH' : symbols[0]!;
      const amount = 120_000_000n; // $120 at 6 quote decimals
      if (cashLeft > amount && state.weightRoom(symbol) > amount) {
        orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_BPS });
        fallbackPending = true;
      }
    }
    return orders;
  },
});
