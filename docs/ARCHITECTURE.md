# Architecture

DogKrakenAgent is a TypeScript monorepo with five workspaces.

```text
packages/
  core/
  agents/
  server/
  dashboard/
  cli/
```

## Core

`packages/core` contains the trading primitives:

- `KrakenBridge` wraps Kraken CLI commands and normalizes JSON responses.
- `KrakenExecutor` turns buys, sells, and futures shorts into ledger entries.
- `DogDataClient` reads DOG market and Bitcoin L1 data from dogdata.xyz.
- `strategies.ts` defines Diamond Paws, Top Dog, and Alpha Hunter.
- `sleeve.ts` defines HODL, REALIZE, TRADE, and HEDGE.
- `ledger.ts` stores append-only trade events.
- `pnl.ts` computes long-sleeve PnL and short-hedge PnL.
- `backtest.ts` replays strategies across historical OHLC candles.
- `arb.ts` detects inventory-based Kraken/Dogswap opportunities.
- `dca-program.ts` manages dip-buy DCA top-up programs.

## Agents

`packages/agents` defines four agent roles:

- Macro.
- On-chain.
- Orderbook.
- Risk.

The first three agents receive disjoint signal sets. Risk receives their outputs plus strategy and sleeve state.

Agent outputs are validated with zod:

```text
MacroProposalSchema
OnchainProposalSchema
OrderbookProposalSchema
RiskVerdictSchema
CouncilDecisionSchema
```

When `ANTHROPIC_API_KEY` is available, the server calls Claude through the Anthropic SDK. Without it, `mockCouncil` produces deterministic proposals from the same live signal payload.

## Council Flow

```text
price + ledger + config
        |
        v
portfolio snapshot
        |
        v
fetch macro + dogdata + orderbook
        |
        v
Macro / On-chain / Orderbook
        |
        v
Risk verdict
        |
        v
pending council stored in councils.jsonl
        |
        v
user accepts or rejects
        |
        v
KrakenExecutor writes ledger entry
```

Risk is the only agent that can return executable actions.

## Sleeves

### HODL

Long spot DOG. Write-only by policy. The council cannot sell it.

### REALIZE

Long spot DOG intended for profit-taking. When the sleeve is above the strategy trigger, Risk can propose selling 50%.

### TRADE

Long spot DOG intended for tactical entries and exits. Risk can buy or sell this sleeve when signals align.

### HEDGE

Short futures exposure on `PF_DOGUSD`. In the ledger, a hedge open is stored as a positive DOG short size and surfaced as negative DOG in snapshots. PnL is inverted:

```text
unrealized hedge PnL = (entry_price - current_price) * short_qty
```

## Server

`packages/server` exposes:

```text
GET  /api/health
GET  /api/status
GET  /api/strategies
POST /api/init
POST /api/allocate
POST /api/dca
POST /api/council
POST /api/council/accept
POST /api/council/reject
GET  /api/history
GET  /api/orderbook
GET  /api/dogdata-tx
GET  /api/backtest
GET  /api/arb
POST /api/arb/accept
GET  /api/programs
POST /api/topup-program
POST /api/program/:id/cancel
POST /api/chat
GET  /api/events
```

The server also runs:

- a 3x/day advisory council scheduler,
- a 5-minute DCA program trigger check,
- file watchers for ledger/council updates,
- an SSE broadcaster for dashboard refreshes.

## Dashboard

`packages/dashboard` is a Vite/React single-page app. It polls the REST API and listens to SSE events. It intentionally uses minimal dependencies so the contest project is easy to inspect.

## CLI

`packages/cli` exposes the `marketmind` and `mm` commands:

```text
init
strategy
allocate
dca
council
status
history
chat
reset
serve
```

The CLI and dashboard share the same core package and runtime files.

## Persistence

All user runtime state is local:

```text
.marketmind/
  config.json
  ledger.jsonl
  councils.jsonl
  programs.json
  arbs.jsonl
```

This makes the prototype easy to reset and avoids accidental publication of user state.

## Failure Modes

The system is designed to degrade gracefully:

- missing Kraken CLI -> simulated fills;
- missing Anthropic key -> mock council;
- dogdata failure -> fewer on-chain signals;
- CoinGecko failure -> macro fields become null;
- orderbook failure -> Orderbook gets null signals;
- no pending council -> accept endpoint refuses execution.

## Security Notes

- `.env` is ignored.
- `.marketmind` is ignored.
- HODL cannot be sold by accepted council actions.
- The project uses Kraken paper commands for contest execution.
- No private key or wallet seed is required.
