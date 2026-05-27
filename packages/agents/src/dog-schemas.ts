import { z } from 'zod';

// 3 specialist analysts (MACRO / ON-CHAIN / ORDERBOOK) + 1 RISK officer.
// Each specialist has DISJOINT signals — no overlap. They each emit a thesis
// + conviction. RISK is the only agent that can return an action that touches
// the paper account; specialists contribute analysis only.

const thesis = z.string().min(1).max(500).transform((s) => s.length > 500 ? s.slice(0, 497) + '...' : s);

// 🌐 MACRO — global market context (BTC dominance, BTC 24h move, regime).
// Future: also reads macro news headlines (news_headlines placeholder).
export const MacroProposalSchema = z.object({
  agent: z.literal('macro'),
  regime: z.enum(['risk_on', 'risk_off', 'neutral']),
  conviction: z.number().min(-1).max(1),
  thesis,
  signals: z.object({
    btc_dominance_pct: z.number().nullable(),
    dxy: z.number().nullable(),
    btc_24h_pct: z.number().nullable(),
    btc_usd: z.number().nullable(),
    news_headlines: z.array(z.string()).nullable().default(null),  // v2 — reserve field shape now
  }),
});

// 🐳 ON-CHAIN — dogdata.xyz signals only (holders, whales, concentration).
// Renamed from "Micro" to clarify scope; the orderbook stuff lives in
// OrderbookProposalSchema below.
export const OnchainProposalSchema = z.object({
  agent: z.literal('onchain'),
  bias: z.enum(['bullish', 'bearish', 'neutral']),
  conviction: z.number().min(-1).max(1),
  thesis,
  signals: z.object({
    top10_holder_pct: z.number().nullable(),
    whale_buys_24h: z.number().nullable(),
    whale_sells_24h: z.number().nullable(),
    holders_total: z.number().nullable(),
    hodl_pump_vs_cost_pct: z.number().nullable(),  // surfaced for the RISK hedge trigger
  }),
});

// 📊 ORDERBOOK — Kraken DOG/USD orderbook only (walls, spread, slippage).
// Brand-new agent in v3.
export const OrderbookProposalSchema = z.object({
  agent: z.literal('orderbook'),
  bias: z.enum(['bullish', 'bearish', 'neutral']),
  conviction: z.number().min(-1).max(1),
  thesis,
  signals: z.object({
    ob_imbalance: z.number().nullable(),               // (bids-asks)/(bids+asks) on top 10 levels
    biggest_buy_wall_dog: z.number().nullable(),       // largest single bid-side level in DOG
    biggest_buy_wall_usd: z.number().nullable(),       //   ... in USD notional
    biggest_sell_wall_dog: z.number().nullable(),      // largest single ask-side level in DOG
    biggest_sell_wall_usd: z.number().nullable(),      //   ... in USD notional
    spread_bp: z.number().nullable(),                   // best ask - best bid, in basis points
    slippage_1k_pct: z.number().nullable(),             // % slippage on a $1000 market buy
  }),
});

// Risk officer. Sleeve constrained to 'trade'|'realize'|'hedge' — HODL is locked.
// hedge_open / hedge_close target the HEDGE sleeve (short futures position).
export const RiskVerdictSchema = z.object({
  agent: z.literal('risk'),
  action: z.enum(['buy', 'sell', 'hold', 'realize', 'rebuy', 'hedge_open', 'hedge_close']),
  sleeve: z.enum(['trade', 'realize', 'hedge']),
  size_pct: z.number().min(0).max(100),
  veto: z.boolean(),
  triggers_hit: z.array(z.string()).default([]),
  rationale: thesis,
});

export const CouncilDecisionSchema = z.object({
  council_id: z.string(),
  ts: z.string(),
  macro: MacroProposalSchema,
  onchain: OnchainProposalSchema,
  orderbook: OrderbookProposalSchema,
  risk: RiskVerdictSchema,
  status: z.enum(['pending', 'accepted', 'rejected', 'executed']),
  context: z.object({
    price_usd: z.number(),
    strategy: z.string(),
    sleeves_dog: z.record(z.number()),
    sleeves_value_usd: z.record(z.number()),
  }),
});

export type MacroProposal = z.infer<typeof MacroProposalSchema>;
export type OnchainProposal = z.infer<typeof OnchainProposalSchema>;
export type OrderbookProposal = z.infer<typeof OrderbookProposalSchema>;
export type RiskVerdict = z.infer<typeof RiskVerdictSchema>;
export type DogCouncilDecision = z.infer<typeof CouncilDecisionSchema>;

// Back-compat aliases — the old single "Micro" type is replaced by Onchain,
// but external code may still reference the old name. Keep these exports so
// nothing else breaks while we migrate call sites.
export const MicroProposalSchema = OnchainProposalSchema;
export type MicroProposal = OnchainProposal;
