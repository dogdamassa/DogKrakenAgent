// Inventory-based arbitrage between Kraken (CEX) and Dogswap on Bitcoin L1.
// Concept: hold $DOG on BOTH venues. When their prices diverge by more than a
// threshold, do the cycle WITHOUT a bridge — sell on the high venue, buy on
// the low one. Inventory rebalances over time via occasional manual bridging,
// but every cycle captures the spread minus fees.

export type ArbVenue = 'kraken' | 'dogswap_l1';

export type ArbOpportunity = {
  spread_pct: number;             // always positive — (high − low) / low * 100
  sell_venue: ArbVenue;           // where price is HIGH (sell here)
  buy_venue: ArbVenue;            // where price is LOW (buy here, build inventory)
  kraken_price_usd: number;
  l1_price_usd: number;
  max_size_dog: number;           // limited by the sell-side inventory + optional cap
  gross_profit_usd: number;       // spread × max_size_dog
  fee_estimate_usd: number;       // Kraken taker (~0.26%) + Dogswap (~0.5%) on notional
  net_profit_usd: number;         // gross − fees
  fetched_at: string;
};

export type ArbDetectOpts = {
  kraken_price: number;
  l1_price: number;
  kraken_dog_balance: number;
  l1_dog_balance: number;
  threshold_pct: number;          // minimum spread to surface an opportunity (e.g. 1.5)
  cap_dog?: number;                // optional max per-trade in DOG
  kraken_fee_pct?: number;         // default 0.26
  l1_fee_pct?: number;             // default 0.50
};

export function detectArb(opts: ArbDetectOpts): ArbOpportunity | null {
  const { kraken_price, l1_price } = opts;
  if (!Number.isFinite(kraken_price) || !Number.isFinite(l1_price) || kraken_price <= 0 || l1_price <= 0) return null;

  const high = Math.max(kraken_price, l1_price);
  const low = Math.min(kraken_price, l1_price);
  const spread_pct = ((high - low) / low) * 100;
  if (spread_pct < opts.threshold_pct) return null;

  const sell_venue: ArbVenue = kraken_price > l1_price ? 'kraken' : 'dogswap_l1';
  const buy_venue: ArbVenue = sell_venue === 'kraken' ? 'dogswap_l1' : 'kraken';

  const sellInv = sell_venue === 'kraken' ? opts.kraken_dog_balance : opts.l1_dog_balance;
  const max_size_dog = Math.min(Math.max(0, sellInv), opts.cap_dog ?? Infinity);
  if (max_size_dog <= 0) return null;

  const gross_profit_usd = (high - low) * max_size_dog;
  const krakenFeePct = opts.kraken_fee_pct ?? 0.26;
  const l1FeePct = opts.l1_fee_pct ?? 0.50;
  const krakenNotional = kraken_price * max_size_dog;
  const l1Notional = l1_price * max_size_dog;
  const fee_estimate_usd = (krakenNotional * krakenFeePct / 100) + (l1Notional * l1FeePct / 100);
  const net_profit_usd = gross_profit_usd - fee_estimate_usd;

  return {
    spread_pct: round2(spread_pct),
    sell_venue,
    buy_venue,
    kraken_price_usd: kraken_price,
    l1_price_usd: l1_price,
    max_size_dog: round6(max_size_dog),
    gross_profit_usd: round2(gross_profit_usd),
    fee_estimate_usd: round2(fee_estimate_usd),
    net_profit_usd: round2(net_profit_usd),
    fetched_at: new Date().toISOString(),
  };
}

// Persisted record of an accepted arb cycle. Append-only to .marketmind/arbs.jsonl.
export type ArbCycle = {
  ts: string;
  opp: ArbOpportunity;
  size_dog: number;                // actual size executed (≤ max_size_dog)
  realized_profit_usd: number;     // (spread × size) − fees, after the fact
  // 'kraken-only': Kraken leg executed for real against paper account; DotSwap
  //   leg remains simulated (no public swap endpoint without a Bitcoin wallet).
  // 'kraken+dogswap': both legs real (requires future L1 wallet integration).
  // 'simulated': nothing executed — pure book-keeping (fallback when Kraken CLI
  //   is unavailable or the user is running the demo without a paper account).
  source: 'kraken-only' | 'kraken+dogswap' | 'simulated';
  ref?: string;
};

function round2(n: number): number { return Math.round(n * 100) / 100; }
function round6(n: number): number { return Math.round(n * 1e6) / 1e6; }
