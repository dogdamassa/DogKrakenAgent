# Public Prompt Reference

These files document the four council roles used by DogKrakenAgent.

The runtime source of truth lives in:

```text
packages/agents/src/dog-prompts.ts
packages/agents/src/dog-schemas.ts
```

The council is intentionally split into disjoint domains:

- Macro reads global crypto regime.
- On-chain reads DOG holder and whale data.
- Orderbook reads Kraken DOG/USD microstructure.
- Risk speaks last and is the only role allowed to propose an executable action.
