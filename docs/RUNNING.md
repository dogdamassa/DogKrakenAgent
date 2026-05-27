# Running DogKrakenAgent

## Requirements

- Node.js 22 or newer.
- npm.
- Kraken CLI installed if you want real paper fills.
- Optional Anthropic API key for live LLM agents.

Without Kraken CLI, the app still runs end to end with simulated fills. Without Anthropic, the council uses a deterministic mock based on live signals.

## Setup

```bash
git clone https://github.com/dogdamassa/DogKrakenAgent.git
cd DogKrakenAgent
npm install
cp .env.example .env
npm run build
```

Edit `.env` if needed:

```bash
ANTHROPIC_API_KEY=
KRAKEN_CLI_MODE=native
KRAKEN_BIN=kraken
PORT=7777
```

On Windows where Kraken is installed in WSL:

```bash
KRAKEN_CLI_MODE=wsl
KRAKEN_BIN=kraken
```

## Kraken Paper Setup

If Kraken CLI is installed:

```bash
kraken paper init --balance 10000 --currency USD
kraken futures paper init --balance 10000 --currency USD
```

The app probes `kraken --version`. If the probe fails, ledger entries are tagged as `simulated`.

## Start The Dashboard

```bash
npx marketmind serve
```

Open:

```text
http://localhost:7777
```

Alternative port:

```bash
npx marketmind serve -p 7788
```

## CLI-Only Demo

```bash
npx marketmind strategy
npx marketmind init --strategy top_dog --deposit 100 --mode lump --force
npx marketmind allocate
npx marketmind status
npx marketmind council
npx marketmind council --accept
npx marketmind history -n 20
```

## DCA Demo

```bash
npx marketmind init --strategy top_dog --deposit 400 --mode dca --amount 100 --buys 1 --days sun --force
npx marketmind dca
```

The server also supports dip-buy DCA programs through the dashboard/API. A program splits a top-up into one to three chunks and fires when DOG drops by the configured percentage from the reference price.

## Health Checks

```bash
curl http://localhost:7777/api/health
curl http://localhost:7777/api/status
curl http://localhost:7777/api/strategies
curl http://localhost:7777/api/arb
```

## Build And Validate

```bash
npm run build
npm run typecheck
```

There is no separate unit-test suite in this prototype. The strongest smoke test is:

```bash
npm run build
npx marketmind strategy
npx marketmind serve
```

Then open the dashboard and run one plan allocation plus one council cycle.

## Runtime Files

Local runtime state is ignored by git:

```text
.marketmind/config.json
.marketmind/ledger.jsonl
.marketmind/councils.jsonl
.marketmind/programs.json
.marketmind/arbs.jsonl
```

To reset local state:

```bash
npx marketmind reset --confirm
```

## Common Issues

### `kraken` Not Found

The app will still work, but fills are simulated. To use real paper trading, install Kraken CLI and make sure `KRAKEN_CLI_MODE` matches your environment.

### Anthropic Chat Fails

Set `ANTHROPIC_API_KEY` in `.env`. Council cycles still work without it because mock mode is built in.

### No DOG Price

The server tries Kraken CLI first, then dogdata.xyz fallbacks. Check network access and `KRAKEN_CLI_MODE`.
