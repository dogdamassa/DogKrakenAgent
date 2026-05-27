# DogKrakenAgent Project Plan

This file is the public project note for the Kraken Agent Zero submission.

## Goal

Ship a complete, inspectable prototype that shows how the Kraken CLI can become the execution layer for a supervised AI strategy desk.

DogKrakenAgent focuses on DOG because DOG lives across both Kraken and Bitcoin L1. That lets the project demonstrate:

- Kraken paper spot execution,
- Kraken Futures paper hedging,
- DOG Bitcoin L1 data,
- Kraken vs Dogswap arbitrage detection,
- human-supervised multi-agent decision making.

## Current Implementation

Implemented:

- TypeScript monorepo with `core`, `agents`, `server`, `dashboard`, and `cli`.
- Three strategy presets: Diamond Paws, Top Dog, Alpha Hunter.
- Four sleeves: HODL, REALIZE, TRADE, HEDGE.
- HODL invariant: the council cannot sell HODL.
- Kraken CLI bridge for market data, paper spot, and paper futures.
- Kraken executor with simulated fallback when CLI is unavailable.
- dogdata.xyz client for DOG market and on-chain signals.
- CoinGecko macro context.
- Four-agent council: Macro, On-chain, Orderbook, Risk.
- zod-validated agent outputs.
- React dashboard served by Express.
- CLI for init, strategy, allocation, DCA, council, status, history, chat, reset, and serve.
- Append-only JSONL runtime state.
- Backtest matrix over Kraken OHLC.
- Inventory-based Kraken/Dogswap arbitrage detector.
- Dip-buy DCA top-up programs.

## Demo Narrative

1. User opens the dashboard.
2. User chooses Top Dog and a $100 plan.
3. DogKrakenAgent splits the allocation into:
   - $60 HODL,
   - $25 REALIZE,
   - $15 TRADE.
4. The council reads live signals.
5. Risk either holds, vetoes, realizes gains, buys TRADE, or opens/closes HEDGE.
6. The user must accept before execution.
7. All fills are recorded in `.marketmind/ledger.jsonl`.

## What Makes It A Kraken Project

The project does not treat Kraken as a passive price API. Kraken CLI is the execution boundary:

- `kraken ticker`
- `kraken orderbook`
- `kraken ohlc`
- `kraken trades`
- `kraken spread`
- `kraken paper buy`
- `kraken paper sell`
- `kraken paper status`
- `kraken futures paper set-leverage`
- `kraken futures paper sell`
- `kraken futures paper buy`

The demo works with real paper fills when the CLI is available and remains inspectable through simulated fills when it is not.

## Submission Checklist

- [x] README explains the product.
- [x] Submission brief explains the judging story.
- [x] Running guide explains local setup.
- [x] Architecture doc explains internals.
- [x] `.env` and `.marketmind` are ignored.
- [x] Build passes.
- [x] Repository pushed to `dogdamassa/DogKrakenAgent`.

## Roadmap

- Personal Bitcoin L1 wallet integration for real per-user DOG inventory.
- Real Dogswap execution leg when a wallet adapter is present.
- WebSocket market streams for lower-latency orderbook updates.
- More deterministic tests around backtest, hedge lifecycle, and arb sizing.
- Optional supervised live-trading mode behind explicit flags and stronger safety checks.
