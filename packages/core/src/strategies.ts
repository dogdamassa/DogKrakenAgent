import type { StrategyId, StrategyPreset, SleeveName } from './sleeve.js';

export const STRATEGY_ORDER: readonly StrategyId[] = ['diamond_paws', 'top_dog', 'alpha_hunter'] as const;

export const STRATEGIES: Record<StrategyId, StrategyPreset> = {
  diamond_paws: {
    id: 'diamond_paws',
    name: 'Diamond Paws',
    tagline: 'just accumulate · few moves, big wins',
    summary: 'Lowest-churn vault profile: most capital compounds in HODL while the council only acts on large moves.',
    risk_tier: 'low',
    playbook: {
      goal: 'Maximize long-horizon DOG exposure while taking only obvious profits.',
      best_for: '$100+ deposits, long horizon, users who want few decisions.',
      accumulation: '80% of each buy goes to HODL; 15% to REALIZE; 5% to TRADE.',
      profit_taking: 'REALIZE sells only after a +50% move from its cost basis.',
      active_trade: 'TRADE stays tiny and waits for unusually strong council alignment.',
      hedge: 'A defensive short can cover 30% of HODL after a +30% HODL pump.',
      guardrails: [
        'TRADE is only 5%, so deposits below $100 break Kraken min-order math.',
        'HODL is never sold; defense comes from REALIZE and HEDGE.',
        'Council cadence is slow by design: 1 check per day.',
      ],
    },
    allocation: { hodl: 0.80, realize: 0.15, trade: 0.05, hedge: 0 },
    realize_trigger_pct: 50,
    council_cadence_per_day: 1,
    min_kraken_order_usd: 5,
    hedge_enabled: true,
    hedge_trigger_pct: 30,
    hedge_size_pct_of_hodl: 30,
    hedge_close_pct: 10,
    hedge_stop_pct: 20,
  },
  top_dog: {
    id: 'top_dog',
    name: 'Top Dog',
    tagline: 'balanced · set & adjust',
    summary: 'Default balanced profile: enough HODL to matter, enough REALIZE/TRADE to react.',
    risk_tier: 'medium',
    playbook: {
      goal: 'Balance accumulation, profit capture, and tactical adds without overtrading.',
      best_for: '$34+ deposits, monthly DCA, users who want a sane default.',
      accumulation: '60% of each buy goes to HODL; 25% to REALIZE; 15% to TRADE.',
      profit_taking: 'REALIZE starts locking gains after a +35% move from its cost basis.',
      active_trade: 'TRADE can add when macro, on-chain, and orderbook signals align.',
      hedge: 'A defensive short can cover 25% of HODL after a +40% HODL pump.',
      guardrails: [
        'Default choice when the user is unsure.',
        'Council checks 3 times per day, enough for regime changes without noise.',
        'Hedge is smaller than Diamond Paws because more capital already sits outside HODL.',
      ],
    },
    allocation: { hodl: 0.60, realize: 0.25, trade: 0.15, hedge: 0 },
    realize_trigger_pct: 35,
    council_cadence_per_day: 3,
    min_kraken_order_usd: 5,
    hedge_enabled: true,
    hedge_trigger_pct: 40,
    hedge_size_pct_of_hodl: 25,
    hedge_close_pct: 15,
    hedge_stop_pct: 20,
  },
  alpha_hunter: {
    id: 'alpha_hunter',
    name: 'Alpha Hunter',
    tagline: 'small budget OK · hands on the wheel',
    summary: 'Most active profile: cheaper to start, faster to realize, and more room for tactical trades.',
    risk_tier: 'high',
    playbook: {
      goal: 'Turn smaller deposits into an active DOG plan with frequent risk checks.',
      best_for: '$17+ deposits, smaller budgets, users who want frequent council reads.',
      accumulation: '40% of each buy goes to HODL; 30% to REALIZE; 30% to TRADE.',
      profit_taking: 'REALIZE starts locking gains after a +20% move from its cost basis.',
      active_trade: 'TRADE has the largest sleeve and can respond to short-term signals.',
      hedge: 'A defensive short can cover 15% of HODL after a +50% HODL pump.',
      guardrails: [
        'Highest action profile, so it needs the strongest attention to vetoes.',
        'Hourly council cadence is for monitoring; it should still skip weak setups.',
        'Hedge is smaller because the portfolio already keeps less capital in HODL.',
      ],
    },
    allocation: { hodl: 0.40, realize: 0.30, trade: 0.30, hedge: 0 },
    realize_trigger_pct: 20,
    council_cadence_per_day: 24,
    min_kraken_order_usd: 5,
    hedge_enabled: true,
    hedge_trigger_pct: 50,
    hedge_size_pct_of_hodl: 15,
    hedge_close_pct: 20,
    hedge_stop_pct: 25,
  },
};

export function getStrategy(id: StrategyId): StrategyPreset {
  return STRATEGIES[id];
}

export function listStrategies(): StrategyPreset[] {
  return STRATEGY_ORDER.map((id) => STRATEGIES[id]);
}

// Smallest NON-ZERO allocation. Hedge has allocation 0 (dynamic) so it must
// be skipped when computing min viable order sizes.
export function smallestSleevePct(preset: StrategyPreset): number {
  let min = Infinity;
  for (const v of Object.values(preset.allocation)) {
    if (v > 0 && v < min) min = v;
  }
  return min === Infinity ? 0 : min;
}

// Minimum DCA per WEEK that keeps every sleeve buy above Kraken's min order.
// min_weekly = ($5 * buys_per_week) / smallest_sleeve_pct
export function minViableWeeklyDCA(preset: StrategyPreset, buysPerWeek: number): number {
  const smallest = smallestSleevePct(preset);
  if (smallest === 0) return preset.min_kraken_order_usd * buysPerWeek;
  return Math.ceil((preset.min_kraken_order_usd * buysPerWeek) / smallest);
}

// Minimum lump-sum that keeps every sleeve buy above Kraken's min order.
// min_lump = $5 / smallest_sleeve_pct
export function minViableLumpSum(preset: StrategyPreset): number {
  const smallest = smallestSleevePct(preset);
  if (smallest === 0) return preset.min_kraken_order_usd;
  return Math.ceil(preset.min_kraken_order_usd / smallest);
}

// Minimum monthly DCA — same math as lump (1 buy of the full amount), but
// kept as its own helper for clarity at call sites.
export function minViableMonthlyDCA(preset: StrategyPreset): number {
  return minViableLumpSum(preset);
}

// Split a single DCA buy into per-sleeve amounts. Sleeves with 0 allocation
// receive 0 (so existing call sites that iterate SLEEVES with `if (usd<=0) continue`
// gracefully skip them).
export function splitDCA(preset: StrategyPreset, amountUsd: number): Record<SleeveName, number> {
  const out = { hodl: 0, trade: 0, realize: 0, hedge: 0 } as Record<SleeveName, number>;
  for (const [sleeve, pct] of Object.entries(preset.allocation) as [SleeveName, number][]) {
    if (pct <= 0) continue;
    out[sleeve] = round2(amountUsd * pct);
  }
  return out;
}

// Returns the sleeves whose share would fall below the Kraken min order.
// Skips sleeves with 0 allocation (they're not being bought).
export function violatesMinOrder(preset: StrategyPreset, amountUsd: number): SleeveName[] {
  const offenders: SleeveName[] = [];
  for (const [sleeve, pct] of Object.entries(preset.allocation) as [SleeveName, number][]) {
    if (pct <= 0) continue;
    if (amountUsd * pct < preset.min_kraken_order_usd) offenders.push(sleeve);
  }
  return offenders;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
