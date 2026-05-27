// Sleeve = an accounting bucket inside the user's paper account.
// HODL is write-only until 2031; TRADE and REALIZE are active spot sleeves.
// HEDGE holds short futures positions on Kraken Futures (PF_DOGUSD perp).
//   - dog_qty stored as a positive "short size"; `side` is 'sell' to open, 'buy' to close
//   - PnL inverted: (entry_price - current_price) × short_qty
//   - collateral_usd tracks margin posted; leverage defaults to 1 for defensive hedging

export type SleeveName = 'hodl' | 'trade' | 'realize' | 'hedge';
export const SLEEVES: readonly SleeveName[] = ['hodl', 'trade', 'realize', 'hedge'] as const;

export type StrategyId = 'diamond_paws' | 'top_dog' | 'alpha_hunter';
export type StrategyRiskTier = 'low' | 'medium' | 'high';

export type StrategyPlaybook = {
  goal: string;
  best_for: string;
  accumulation: string;
  profit_taking: string;
  active_trade: string;
  hedge: string;
  guardrails: string[];
};

export type StrategyPreset = {
  id: StrategyId;
  name: string;
  tagline: string;
  summary: string;
  risk_tier: StrategyRiskTier;
  playbook: StrategyPlaybook;
  allocation: Record<SleeveName, number>; // sums to 1.0 (hedge is always 0 — it's dynamic)
  realize_trigger_pct: number;            // e.g. 35 = sell REALIZE sleeve on +35% pump from cost basis
  council_cadence_per_day: number;
  min_kraken_order_usd: number;           // floor enforced by Kraken (we assume $5)
  // Hedge strategy (defensive short on Kraken Futures DOG perp)
  hedge_enabled: boolean;
  hedge_trigger_pct: number;              // open when price >= HODL avg cost × (1 + this/100)
  hedge_size_pct_of_hodl: number;         // notional short = X% of HODL mark value
  hedge_close_pct: number;                // close when price retraces to HODL avg cost × (1 + this/100)
  hedge_stop_pct: number;                 // emergency close when price runs past entry × (1 + this/100)
};

export type DayOfWeek = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
// 'lump' = one-shot now. 'dca' = recurring weekly (1/2/3 buys per week).
// 'dca_monthly' = recurring once a month on a specific day-of-month (1..28).
export type AllocationMode = 'lump' | 'dca' | 'dca_monthly';

export type DcaConfig = {
  amount_usd: number;                     // per-buy amount
  // weekly cadence (when MarketMindConfig.mode === 'dca'):
  buys_per_week?: 1 | 2 | 3;
  days_of_week?: DayOfWeek[];             // exactly buys_per_week entries
  // monthly cadence (when MarketMindConfig.mode === 'dca_monthly'):
  day_of_month?: number;                  // 1..28 (avoids month-end edge cases)
};

export type MarketMindConfig = {
  strategy: StrategyId;
  mode: AllocationMode;
  total_deposit_usd: number;              // initial capital user committed
  dca?: DcaConfig;                        // present when mode === 'dca' OR 'dca_monthly'
  // Optional: enables inventory-based arbitrage against Kraken CEX
  l1_inventory_dog?: number;              // DOG holdings on Bitcoin L1 (swap.dogofbitcoin.com)
  arb_threshold_pct?: number;             // minimum spread to surface (default 1.5)
  created_at: string;
};

export type LedgerEntryType = 'dca' | 'lump' | 'trade' | 'realize' | 'rebuy' | 'hedge_open' | 'hedge_close';

export type LedgerEntry = {
  ts: string;
  type: LedgerEntryType;
  sleeve: SleeveName;
  side: 'buy' | 'sell';
  dog_qty: number;
  usd_amount: number;
  price_usd: number;
  source: 'kraken' | 'simulated';
  ref?: string; // council_id, dca run id, etc
  note?: string;
  // Hedge-only fields (present on hedge_open/hedge_close entries)
  collateral_usd?: number;     // margin posted on open
  leverage?: number;           // futures leverage, default 1
  entry_price_usd?: number;    // captured at open; needed by PnL since close entries carry the current (close) price in price_usd
};

export type SleeveBalance = {
  sleeve: SleeveName;
  dog: number;
  cost_basis_usd: number;
  realized_pnl: number;
  mark_value: number;
  unrealized_pnl: number;
};

export type PortfolioSnapshot = {
  price_usd: number;
  fetched_at: string;
  sleeves: Record<SleeveName, SleeveBalance>;
  total_dog: number;
  total_cost_basis: number;
  total_realized: number;
  total_mark: number;
  total_unrealized: number;
  total_pnl_pct: number;
};
