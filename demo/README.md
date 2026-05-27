# Demo Notes

This folder is reserved for scripted demo scenarios and future regression fixtures.

The current contest demo can be run directly from the CLI:

```bash
npm run build
npx marketmind init --strategy top_dog --deposit 100 --mode lump --force
npx marketmind allocate
npx marketmind council
npx marketmind status
```

For the dashboard flow:

```bash
npx marketmind serve
```

Then open `http://localhost:7777`, choose a strategy, allocate, run council, and inspect arbitrage/backtest panels.
