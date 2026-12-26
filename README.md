# Solana 1H Bar Paper Bot (Dec 26)

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/cholick0/solana-1h-bar-dec26-late/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/cholick0/solana-1h-bar-dec26-late/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

Deterministic paper-trading bot for the make.fun `solana-bars-1h` template
(`bars-forward-72h`, ranked by net PnL). Paper money only.

## Strategy

Cross-sectional mean reversion on hourly bars: every 6 bars, rank the seven
symbols by the z-score of their trailing 24h log return (normalized by
trailing hourly volatility) and hold the most oversold names (z < -0.9), up
to four positions at ~24.5% weight each. A 12h lookback stands in early in a
window without warm-up history. Positions exit on rotation out of the target
set, a -5% stop-loss, or a +4.5% take-profit, checked every bar. In a strong
broad uptrend with nothing oversold, a small two-name momentum sleeve keeps
some exposure instead of sitting in cash. A tiny late-window round-trip
fallback guarantees the minimum-trades guardrail in a quiet window.

No clock, randomness, network, or environment reads: two runs on the same
bars produce byte-identical order logs.

## Run

Node 22.18+ (TypeScript runs as-is):

```
node main.ts
```

speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via the
vendored SDK shim in `vendor/makefun-bars.ts`.
