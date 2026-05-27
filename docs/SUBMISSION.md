# Kraken Agent Zero Submission: DogKrakenAgent

## 30-Second Pitch

DogKrakenAgent is a supervised AI trading desk for DOG on Kraken. Instead of letting one model buy or sell impulsively, it splits capital into HODL, REALIZE, TRADE, and HEDGE sleeves, then lets a four-agent council decide when anything is allowed to happen.

The key idea: **HODL is sacred, profits are separated, tactical trades are limited, and hedges protect pumps without selling spot DOG.**

Everything runs through the Kraken CLI in paper mode, with an optional live Claude council and a deterministic fallback for demos.

## Why It Is Original

1. **Sleeve-based trading, not one-position trading.** The system models a DOG holder's lifecycle: accumulate, realize, trade tactically, and hedge. Each sleeve has different permissions.

2. **Risk-first multi-agent council.** Macro, On-chain, and Orderbook agents can analyze, but only Risk can propose an action. Risk has hard veto and cannot touch HODL.

3. **Defensive futures hedge.** When HODL is up strongly, the system can open a Kraken Futures paper short on `PF_DOGUSD` to defend gains without selling the HODL sleeve.

4. **Inventory-based L1/CEX arbitrage.** The arb engine compares Kraken and Dogswap L1 prices, but only surfaces an opportunity if the user has DOG inventory on the sell side.

5. **Demo-safe execution.** Real Kraken paper fills are used when available. If Kraken CLI is not installed, the app continues with simulated fills and marks them explicitly.

## What Judges See

The dashboard starts with an onboarding flow:

- choose Diamond Paws, Top Dog, or Alpha Hunter,
- enter deposit amount,
- choose lump sum, weekly DCA, or monthly DCA,
- optionally enter L1 DOG inventory for arb detection.

After the plan is saved:

- the main action allocates capital across sleeves,
- the status table shows DOG, cost basis, realized PnL, mark value, and unrealized PnL,
- the council panel shows Macro, On-chain, Orderbook, and Risk,
- the pending action can be accepted or rejected,
- the arb panel shows Kraken vs Dogswap spread and net profit estimate,
- the backtest panel compares all three playbooks across historical Kraken OHLC.

## Technical Execution

- **Language:** TypeScript strict.
- **Monorepo:** npm workspaces.
- **Backend:** Express REST API plus SSE event stream.
- **Frontend:** Vite + React.
- **Validation:** zod schemas for agent outputs and council decisions.
- **Execution:** Kraken CLI through `execa`.
- **Storage:** append-only JSONL ledgers under `.marketmind/`.
- **LLM:** optional Anthropic SDK with system-prompt caching.
- **Fallback:** rule-based mock council when no `ANTHROPIC_API_KEY` is set.

## Kraken CLI Coverage

The code wraps these command families:

- `kraken ticker DOG/USD`
- `kraken orderbook DOG/USD --count 20`
- `kraken ohlc DOG/USD --interval 1440`
- `kraken trades DOG/USD`
- `kraken spread DOG/USD`
- `kraken paper init`
- `kraken paper status`
- `kraken paper balance`
- `kraken paper positions`
- `kraken paper history`
- `kraken paper orders`
- `kraken paper buy`
- `kraken paper sell`
- `kraken paper reset`
- `kraken futures paper init`
- `kraken futures paper status`
- `kraken futures paper balance`
- `kraken futures paper positions`
- `kraken futures paper set-leverage`
- `kraken futures paper sell`
- `kraken futures paper buy`

That gives the judges a broad view of market data, spot paper trading, account reconciliation, and futures paper hedging.

## Strategy Details

### Diamond Paws

The lowest churn profile. It is mostly HODL, only realizes after a large pump, and opens the largest defensive hedge because the user keeps more capital in the long-term vault.

### Top Dog

The default. It balances long-term accumulation with profit capture and a small tactical sleeve. It checks the council three times per day.

### Alpha Hunter

The most active profile. It works for smaller deposits because all non-zero sleeves are large enough to clear the assumed Kraken minimum order. It has the lowest profit trigger and the highest TRADE allocation.

## Risk Rules

The system enforces these constraints:

- HODL cannot be sold.
- Risk verdicts can only target TRADE, REALIZE, or HEDGE.
- Hedge opens only after a strategy-specific HODL pump.
- Hedge closes on retrace or stop-loss.
- REALIZE sells only after strategy-specific profit triggers.
- TRADE buys require enough combined conviction from Macro + On-chain + Orderbook.
- Bearish consensus or one severe specialist warning can veto all action.

## Practical Usefulness

For DOG holders, the tool turns an emotional meme-asset position into a repeatable process:

- what to hold forever,
- what to sell during pumps,
- what to trade tactically,
- when to hedge,
- when to do nothing.

For Kraken users, it demonstrates how the Kraken CLI can be the execution layer for supervised AI workflows without giving the model uncontrolled authority.

For developers, it is a template for multi-agent trading systems with typed outputs, append-only audit logs, and execution fallbacks.

## Current Limits

- Kraken trading is paper mode only.
- The Dogswap leg of arbitrage is simulated until wallet integration exists.
- Anthropic live mode requires `ANTHROPIC_API_KEY`; mock mode is deterministic.
- The app is a contest prototype, not production trading infrastructure.

## Repository

https://github.com/dogdamassa/DogKrakenAgent
