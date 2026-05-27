import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'node:crypto';
import type {
  LedgerEntry,
  PortfolioSnapshot,
  StrategyPreset,
  DogDataClient,
  KrakenBridge,
} from '@marketmind/core';
import { fetchMacro } from '@marketmind/core';
import {
  MacroProposalSchema,
  OnchainProposalSchema,
  OrderbookProposalSchema,
  RiskVerdictSchema,
  type MacroProposal,
  type OnchainProposal,
  type OrderbookProposal,
  type RiskVerdict,
  type DogCouncilDecision,
} from './dog-schemas.js';
import { MACRO_SYSTEM, ONCHAIN_SYSTEM, ORDERBOOK_SYSTEM, RISK_SYSTEM } from './dog-prompts.js';

export type DogCouncilOpts = {
  strategy: StrategyPreset;
  entries: LedgerEntry[];
  snapshot: PortfolioSnapshot;
  dogdata: DogDataClient;
  kraken?: KrakenBridge | undefined;
  anthropic?: Anthropic | undefined;
  models?: { macro?: string; onchain?: string; orderbook?: string; risk?: string };
};

export async function runDogCouncil(opts: DogCouncilOpts): Promise<DogCouncilDecision> {
  const council_id = randomUUID().slice(0, 8);
  const ts = new Date().toISOString();

  // ── 1. Gather signals into 3 DISJOINT specialist payloads ──
  const [walls, concentration, whales, macroSnap, stats] = await Promise.allSettled([
    fetchOrderbookSignals(opts.kraken),
    opts.dogdata.getConcentration().catch(() => null),
    opts.dogdata.getWhaleAlerts(5_000_000).catch(() => []),
    fetchMacro(),
    opts.dogdata.getStats().catch(() => null),
  ]);

  const obSignalsRaw = walls.status === 'fulfilled' ? walls.value : null;
  const concResult = concentration.status === 'fulfilled' ? concentration.value : null;
  const whalesResult = whales.status === 'fulfilled' ? whales.value : [];
  const macroResult = macroSnap.status === 'fulfilled' ? macroSnap.value : null;
  const statsResult = stats.status === 'fulfilled' ? stats.value : null;

  const whaleBuys24h = whalesResult.filter((w) => w.type?.toLowerCase().includes('buy') || w.type?.toLowerCase().includes('accumulation')).length;
  const whaleSells24h = whalesResult.filter((w) => w.type?.toLowerCase().includes('sell') || w.type?.toLowerCase().includes('distribution')).length;

  // 🌐 MACRO domain: global crypto regime
  const macroSignals = {
    btc_dominance_pct: macroResult?.btc_dominance_pct ?? null,
    dxy: macroResult?.dxy ?? null,
    btc_24h_pct: macroResult?.btc_24h_pct ?? null,
    btc_usd: macroResult?.btc_usd ?? null,
    news_headlines: null,
  };

  // 🐳 ON-CHAIN domain: holders + whales + HODL pump (dogdata only)
  const hodlSleeve = opts.snapshot.sleeves.hodl;
  const hodlAvgCost = hodlSleeve.dog > 0 ? hodlSleeve.cost_basis_usd / hodlSleeve.dog : 0;
  const hodlPumpVsCostPct = hodlAvgCost > 0 ? ((opts.snapshot.price_usd - hodlAvgCost) / hodlAvgCost) * 100 : 0;
  const onchainSignals = {
    top10_holder_pct: concResult?.top10Pct ?? null,
    whale_buys_24h: whaleBuys24h,
    whale_sells_24h: whaleSells24h,
    holders_total: statsResult?.totalHolders ?? null,
    hodl_pump_vs_cost_pct: round2(hodlPumpVsCostPct),
  };

  // 📊 ORDERBOOK domain: Kraken DOG/USD microstructure only
  const orderbookSignals = {
    ob_imbalance: obSignalsRaw?.imbalance ?? null,
    biggest_buy_wall_dog: obSignalsRaw?.biggest_buy_dog ?? null,
    biggest_buy_wall_usd: obSignalsRaw?.biggest_buy_usd ?? null,
    biggest_sell_wall_dog: obSignalsRaw?.biggest_sell_dog ?? null,
    biggest_sell_wall_usd: obSignalsRaw?.biggest_sell_usd ?? null,
    spread_bp: obSignalsRaw?.spread_bp ?? null,
    slippage_1k_pct: obSignalsRaw?.slippage_1k_pct ?? null,
  };

  // ── 2. Run agents (real or mock) ──
  let macro: MacroProposal;
  let onchain: OnchainProposal;
  let orderbook: OrderbookProposal;
  let risk: RiskVerdict;

  if (opts.anthropic) {
    const userPayloadMacro = JSON.stringify({
      price_usd: opts.snapshot.price_usd,
      signals: macroSignals,
    });
    const userPayloadOnchain = JSON.stringify({
      price_usd: opts.snapshot.price_usd,
      hodl: { dog: hodlSleeve.dog, avg_cost_usd: hodlAvgCost },
      signals: onchainSignals,
    });
    const userPayloadOrderbook = JSON.stringify({
      price_usd: opts.snapshot.price_usd,
      signals: orderbookSignals,
    });

    // All 4 LLM calls default to Haiku 4.5 (cheapest Claude 4.x).
    // 3 specialists + risk per cycle ≈ $0.003 with prompt caching.
    const haiku = 'claude-haiku-4-5-20251001';
    [macro, onchain, orderbook] = await Promise.all([
      callAgent<MacroProposal>(opts.anthropic, opts.models?.macro ?? haiku, MACRO_SYSTEM, userPayloadMacro, MacroProposalSchema),
      callAgent<OnchainProposal>(opts.anthropic, opts.models?.onchain ?? haiku, ONCHAIN_SYSTEM, userPayloadOnchain, OnchainProposalSchema),
      callAgent<OrderbookProposal>(opts.anthropic, opts.models?.orderbook ?? haiku, ORDERBOOK_SYSTEM, userPayloadOrderbook, OrderbookProposalSchema),
    ]);

    const userPayloadRisk = JSON.stringify({
      strategy: {
        id: opts.strategy.id,
        realize_trigger_pct: opts.strategy.realize_trigger_pct,
        hedge_enabled: opts.strategy.hedge_enabled,
        hedge_trigger_pct: opts.strategy.hedge_trigger_pct,
        hedge_size_pct_of_hodl: opts.strategy.hedge_size_pct_of_hodl,
        hedge_close_pct: opts.strategy.hedge_close_pct,
        hedge_stop_pct: opts.strategy.hedge_stop_pct,
      },
      price_usd: opts.snapshot.price_usd,
      sleeves: opts.snapshot.sleeves,
      macro, onchain, orderbook,
    });
    risk = await callAgent<RiskVerdict>(
      opts.anthropic,
      opts.models?.risk ?? haiku,
      RISK_SYSTEM,
      userPayloadRisk,
      RiskVerdictSchema,
    );
  } else {
    ({ macro, onchain, orderbook, risk } = mockCouncil(opts.snapshot, opts.strategy, opts.entries, macroSignals, onchainSignals, orderbookSignals));
  }

  const decision: DogCouncilDecision = {
    council_id,
    ts,
    macro,
    onchain,
    orderbook,
    risk,
    status: 'pending',
    context: {
      price_usd: opts.snapshot.price_usd,
      strategy: opts.strategy.id,
      sleeves_dog: {
        hodl: opts.snapshot.sleeves.hodl.dog,
        trade: opts.snapshot.sleeves.trade.dog,
        realize: opts.snapshot.sleeves.realize.dog,
        hedge: opts.snapshot.sleeves.hedge.dog,
      },
      sleeves_value_usd: {
        hodl: opts.snapshot.sleeves.hodl.mark_value,
        trade: opts.snapshot.sleeves.trade.mark_value,
        realize: opts.snapshot.sleeves.realize.mark_value,
        hedge: opts.snapshot.sleeves.hedge.mark_value,
      },
    },
  };

  // Defense-in-depth: HODL must never appear in a risk verdict. trade,
  // realize, and hedge are all allowed (zod schema already enforces, but
  // belt-and-suspenders).
  if ((risk.sleeve as string) === 'hodl') {
    throw new Error('council emitted risk verdict targeting HODL sleeve — this is forbidden');
  }
  return decision;
}

// ── Kraken orderbook signals (feeds the ORDERBOOK specialist) ──

type OrderbookSignals = {
  imbalance: number | null;
  biggest_buy_dog: number | null;
  biggest_buy_usd: number | null;
  biggest_sell_dog: number | null;
  biggest_sell_usd: number | null;
  spread_bp: number | null;
  slippage_1k_pct: number | null;
};

async function fetchOrderbookSignals(kraken?: KrakenBridge): Promise<OrderbookSignals | null> {
  if (!kraken) return null;
  try {
    const ob = await kraken.orderbook('DOG/USD', 20);
    const topBids = ob.bids.slice(0, 10);
    const topAsks = ob.asks.slice(0, 10);
    const bidsUsd = topBids.reduce((s, b) => s + b.price * b.volume, 0);
    const asksUsd = topAsks.reduce((s, a) => s + a.price * a.volume, 0);

    // Biggest single level on each side — surface the actual DOG qty AND USD.
    const biggestBid = topBids.reduce((best, b) => b.volume > (best?.volume ?? 0) ? b : best, topBids[0]);
    const biggestAsk = topAsks.reduce((best, a) => a.volume > (best?.volume ?? 0) ? a : best, topAsks[0]);

    // Spread in basis points
    const bestBid = topBids[0]?.price ?? 0;
    const bestAsk = topAsks[0]?.price ?? 0;
    const spread_bp = bestBid > 0 && bestAsk > 0 ? round2(((bestAsk - bestBid) / bestBid) * 10000) : null;

    // Slippage estimate on a $1000 market buy
    let needed = 1000;
    let lastFillPrice = bestAsk;
    for (const lvl of ob.asks) {
      if (needed <= 0) break;
      const take = Math.min(lvl.price * lvl.volume, needed);
      needed -= take;
      lastFillPrice = lvl.price;
    }
    const slippage_1k_pct = bestAsk > 0 ? round2(((lastFillPrice - bestAsk) / bestAsk) * 100) : null;

    return {
      imbalance: bidsUsd + asksUsd > 0 ? round2((bidsUsd - asksUsd) / (bidsUsd + asksUsd)) : 0,
      biggest_buy_dog: biggestBid ? round2(biggestBid.volume) : null,
      biggest_buy_usd: biggestBid ? round2(biggestBid.price * biggestBid.volume) : null,
      biggest_sell_dog: biggestAsk ? round2(biggestAsk.volume) : null,
      biggest_sell_usd: biggestAsk ? round2(biggestAsk.price * biggestAsk.volume) : null,
      spread_bp,
      slippage_1k_pct,
    };
  } catch {
    return null;
  }
}

// ── LLM call helper with JSON-only contract enforcement ──

async function callAgent<T>(
  client: Anthropic,
  model: string,
  system: string,
  userPayload: string,
  schema: { parse: (x: unknown) => T },
): Promise<T> {
  // cache_control is supported at runtime by the SDK but not yet in the public
  // TextBlockParam type — cast keeps prompt-caching enabled without losing types
  // on the rest of the call.
  const systemBlocks = [
    { type: 'text', text: system, cache_control: { type: 'ephemeral' } },
  ] as unknown as Anthropic.MessageParam['content'];
  const res = await client.messages.create({
    model,
    max_tokens: 600,
    system: systemBlocks as unknown as string,
    messages: [{ role: 'user', content: userPayload }],
  });
  let text = '';
  for (const block of res.content) if (block.type === 'text') text += block.text;
  const json = extractJson(text);
  return schema.parse(JSON.parse(json));
}

function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (fenced?.[1]) return fenced[1].trim();
  const obj = text.match(/\{[\s\S]*\}/);
  if (obj?.[0]) return obj[0];
  throw new Error('agent returned no JSON object');
}

// ── Mock council (no API key) ──
// Deterministic, but composes its thesis from the *actual* dogdata + sleeve
// signals so the demo feels alive even offline. Goal: every line on screen
// should reference a real number the user can see in the dashboard.

function mockCouncil(
  snap: PortfolioSnapshot,
  strategy: StrategyPreset,
  entries: LedgerEntry[],
  macroSignals: MacroProposal['signals'],
  onchainSignals: OnchainProposal['signals'],
  orderbookSignals: OrderbookProposal['signals'],
): { macro: MacroProposal; onchain: OnchainProposal; orderbook: OrderbookProposal; risk: RiskVerdict } {
  const realize = snap.sleeves.realize;
  const realizePnlPct = realize.cost_basis_usd > 0 ? (realize.unrealized_pnl / realize.cost_basis_usd) * 100 : 0;

  // ── 🌐 MACRO ── BTC + dominance only (no DOG-specific reads here)
  const btcDom = macroSignals.btc_dominance_pct;
  const btc24h = macroSignals.btc_24h_pct;

  let macroRegime: MacroProposal['regime'] = 'neutral';
  let macroConv = 0;
  const macroBits: string[] = [];

  if (btc24h !== null) {
    if (btc24h > 3) { macroConv += 0.4; macroBits.push(`BTC +${btc24h.toFixed(1)}% 24h — risk on`); }
    else if (btc24h < -3) { macroConv -= 0.4; macroBits.push(`BTC ${btc24h.toFixed(1)}% 24h — risk off`); }
    else macroBits.push(`BTC ${btc24h >= 0 ? '+' : ''}${btc24h.toFixed(1)}% 24h — flat`);
  }
  if (btcDom !== null) {
    if (btcDom > 55) { macroConv -= 0.2; macroBits.push(`BTC dom ${btcDom.toFixed(1)}% — alts compressed`); }
    else if (btcDom < 45) { macroConv += 0.2; macroBits.push(`BTC dom ${btcDom.toFixed(1)}% — alt season`); }
    else macroBits.push(`BTC dom ${btcDom.toFixed(1)}% — normal range`);
  }
  if (!macroBits.length) macroBits.push('macro feed unavailable — neutral');
  if (macroConv > 0.3) macroRegime = 'risk_on';
  else if (macroConv < -0.3) macroRegime = 'risk_off';
  else macroRegime = 'neutral';

  const macro: MacroProposal = {
    agent: 'macro',
    regime: macroRegime,
    conviction: round2(clamp(macroConv, -1, 1)),
    thesis: macroBits.join('. ') + '.',
    signals: macroSignals,
  };

  // ── 🐳 ON-CHAIN ── dogdata signals only (holders, whales, concentration)
  const whaleBuys = onchainSignals.whale_buys_24h ?? 0;
  const whaleSells = onchainSignals.whale_sells_24h ?? 0;
  const whaleNet = whaleBuys - whaleSells;
  const top10 = onchainSignals.top10_holder_pct ?? 0;
  const holders = onchainSignals.holders_total;
  const hodlPump = onchainSignals.hodl_pump_vs_cost_pct ?? 0;

  let onchainConv = 0;
  const onchainBits: string[] = [];
  if (whaleNet !== 0) {
    onchainConv += clamp(whaleNet * 0.15, -0.5, 0.5);
    onchainBits.push(`whales 24h net ${whaleNet > 0 ? '+' : ''}${whaleNet}`);
  } else {
    onchainBits.push('no whale flow > 5M in 24h');
  }
  if (top10 > 0) {
    if (top10 > 70) { onchainConv -= 0.25; onchainBits.push(`top-10 hold ${top10.toFixed(1)}% — whale-dependent`); }
    else if (top10 < 50) { onchainConv += 0.15; onchainBits.push(`top-10 hold ${top10.toFixed(1)}% — distributed`); }
    else onchainBits.push(`top-10 hold ${top10.toFixed(1)}% — normal`);
  }
  if (holders) onchainBits.push(`${holders.toLocaleString('en-US')} holders`);
  if (hodlPump !== 0) onchainBits.push(`HODL ${hodlPump >= 0 ? '+' : ''}${hodlPump.toFixed(1)}% vs cost`);
  const onchainBias: OnchainProposal['bias'] = onchainConv > 0.2 ? 'bullish' : onchainConv < -0.2 ? 'bearish' : 'neutral';

  const onchain: OnchainProposal = {
    agent: 'onchain',
    bias: onchainBias,
    conviction: round2(clamp(onchainConv, -1, 1)),
    thesis: onchainBits.join('. ') + '.',
    signals: onchainSignals,
  };

  // ── 📊 ORDERBOOK ── Kraken DOG/USD microstructure only
  const buyWallDog = orderbookSignals.biggest_buy_wall_dog ?? 0;
  const sellWallDog = orderbookSignals.biggest_sell_wall_dog ?? 0;
  const buyWallUsd = orderbookSignals.biggest_buy_wall_usd ?? 0;
  const sellWallUsd = orderbookSignals.biggest_sell_wall_usd ?? 0;
  const obImb = orderbookSignals.ob_imbalance ?? 0;
  const spread = orderbookSignals.spread_bp;
  const slippage = orderbookSignals.slippage_1k_pct;

  let obConv = 0;
  const obBits: string[] = [];
  if (buyWallDog >= 20_000_000 || sellWallDog >= 20_000_000) {
    if (buyWallDog > sellWallDog) {
      obConv += 0.4;
      obBits.push(`🚨 high buy wall ${fmtUsdShort(buyWallDog)} DOG ($${fmtUsdShort(buyWallUsd)}) — strong support`);
    } else {
      obConv -= 0.4;
      obBits.push(`🚨 high sell wall ${fmtUsdShort(sellWallDog)} DOG ($${fmtUsdShort(sellWallUsd)}) — resistance overhead`);
    }
  } else if (buyWallUsd > 0 || sellWallUsd > 0) {
    obBits.push(`biggest walls: buy ${fmtUsdShort(buyWallDog)} DOG / sell ${fmtUsdShort(sellWallDog)} DOG`);
  } else {
    obBits.push('book thin — no significant walls');
  }
  if (Math.abs(obImb) > 0.15) {
    obConv += clamp(obImb * 0.5, -0.4, 0.4);
    obBits.push(`OB imbalance ${(obImb * 100).toFixed(0)}% (${obImb > 0 ? 'bid pressure' : 'ask pressure'})`);
  }
  if (spread !== null && slippage !== null) {
    obBits.push(`spread ${spread.toFixed(1)} bp · $1k slippage ${slippage.toFixed(2)}%`);
    if (slippage > 1.0) obConv -= 0.1;  // illiquid book penalty
  }
  const obBias: OrderbookProposal['bias'] = obConv > 0.2 ? 'bullish' : obConv < -0.2 ? 'bearish' : 'neutral';

  const orderbook: OrderbookProposal = {
    agent: 'orderbook',
    bias: obBias,
    conviction: round2(clamp(obConv, -1, 1)),
    thesis: obBits.join('. ') + '.',
    signals: orderbookSignals,
  };

  // ── 🛡 RISK ── combines all 3 (threshold ±0.6 since 3 inputs)
  const combined = macro.conviction + onchain.conviction + orderbook.conviction;
  let risk: RiskVerdict;

  // Hedge state pulled from snapshot (computeSleeveBalances tracks the short)
  const hedgeSleeve = snap.sleeves.hedge;
  const hedgeShortQty = Math.abs(hedgeSleeve.dog); // dog field is surfaced as negative for shorts
  const hedgeHasOpenShort = hedgeShortQty > 0;
  // The avg entry price isn't on the SleeveBalance directly; reconstruct from
  // open ledger entries (last hedge_open before any matching hedge_close).
  const hedgeEntryAvg = hedgeHasOpenShort ? computeHedgeEntryAvg(entries) : 0;
  const hodlPumpPct = onchainSignals.hodl_pump_vs_cost_pct ?? 0;
  const currentPrice = snap.price_usd;

  // ── 0. HEDGE close (stop-loss first) ──
  if (
    strategy.hedge_enabled && hedgeHasOpenShort && hedgeEntryAvg > 0 &&
    currentPrice >= hedgeEntryAvg * (1 + strategy.hedge_stop_pct / 100)
  ) {
    risk = {
      agent: 'risk',
      action: 'hedge_close',
      sleeve: 'hedge',
      size_pct: 100,
      veto: false,
      triggers_hit: [`hedge_stop_loss @ entry × +${strategy.hedge_stop_pct}%`],
      rationale: `Price ${currentPrice.toFixed(6)} ran past hedge entry avg ${hedgeEntryAvg.toFixed(6)} by +${(((currentPrice - hedgeEntryAvg) / hedgeEntryAvg) * 100).toFixed(1)}% — closing short to cap losses.`,
    };
  }
  // ── 0b. HEDGE close (retrace = hedge did its job) ──
  else if (
    strategy.hedge_enabled && hedgeHasOpenShort &&
    hodlPumpPct <= strategy.hedge_close_pct
  ) {
    risk = {
      agent: 'risk',
      action: 'hedge_close',
      sleeve: 'hedge',
      size_pct: 100,
      veto: false,
      triggers_hit: [`hedge_close_trigger @ HODL +${strategy.hedge_close_pct}%`],
      rationale: `DOG retraced to +${hodlPumpPct.toFixed(1)}% over HODL cost — closing short to lock the realized gain.`,
    };
  }
  // ── 0c. HEDGE open (pump past trigger, no open short yet) ──
  else if (
    strategy.hedge_enabled && !hedgeHasOpenShort &&
    hodlPumpPct >= strategy.hedge_trigger_pct
  ) {
    risk = {
      agent: 'risk',
      action: 'hedge_open',
      sleeve: 'hedge',
      size_pct: strategy.hedge_size_pct_of_hodl,
      veto: false,
      triggers_hit: [`hedge_trigger @ HODL +${strategy.hedge_trigger_pct}%`],
      rationale: `DOG up +${hodlPumpPct.toFixed(1)}% vs HODL cost. Opening a ${strategy.hedge_size_pct_of_hodl}% short on PF_DOGUSD to defend gains without selling HODL.`,
    };
  }
  // ── 1. REALIZE trigger ──
  else if (realizePnlPct >= strategy.realize_trigger_pct) {
    risk = {
      agent: 'risk',
      action: 'realize',
      sleeve: 'realize',
      size_pct: 50,
      veto: false,
      triggers_hit: [`realize_trigger @ +${strategy.realize_trigger_pct}%`],
      rationale: `REALIZE sleeve at +${realizePnlPct.toFixed(1)}% past +${strategy.realize_trigger_pct}% trigger — selling 50% to lock the gain.`,
    };
  } else if (combined > 0.6 && entries.some((e) => e.sleeve === 'trade')) {
    risk = {
      agent: 'risk',
      action: 'buy',
      sleeve: 'trade',
      size_pct: 30,
      veto: false,
      triggers_hit: ['3 specialists aligned bullish', `combined +${combined.toFixed(2)}`],
      rationale: `Macro ${macro.regime} (+${macro.conviction.toFixed(2)}) + Onchain ${onchain.bias} (+${onchain.conviction.toFixed(2)}) + Orderbook ${orderbook.bias} (+${orderbook.conviction.toFixed(2)}) = +${combined.toFixed(2)} → add to TRADE sleeve at 30%.`,
    };
  } else if (combined < -0.6 || macro.conviction < -0.7 || onchain.conviction < -0.7 || orderbook.conviction < -0.7) {
    risk = {
      agent: 'risk',
      action: 'hold',
      sleeve: 'trade',
      size_pct: 0,
      veto: true,
      triggers_hit: ['specialist veto', `combined ${combined.toFixed(2)}`],
      rationale: `Macro ${macro.regime} (${macro.conviction.toFixed(2)}) + Onchain ${onchain.bias} (${onchain.conviction.toFixed(2)}) + Orderbook ${orderbook.bias} (${orderbook.conviction.toFixed(2)}) = ${combined.toFixed(2)} — vetoing entries.`,
    };
  } else {
    const reasons: string[] = [];
    if (realizePnlPct >= 0) reasons.push(`REALIZE +${realizePnlPct.toFixed(1)}% below +${strategy.realize_trigger_pct}% trigger`);
    else reasons.push(`REALIZE ${realizePnlPct.toFixed(1)}% — no rebuy condition`);
    reasons.push(`combined ${combined >= 0 ? '+' : ''}${combined.toFixed(2)} (need ±0.60 across macro/onchain/orderbook to act)`);
    risk = {
      agent: 'risk',
      action: 'hold',
      sleeve: 'trade',
      size_pct: 0,
      veto: false,
      triggers_hit: [],
      rationale: reasons.join('; ') + '.',
    };
  }
  return { macro, onchain, orderbook, risk };
}

function clamp(n: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, n)); }
function round2(n: number): number { return Math.round(n * 100) / 100; }
function fmtUsdShort(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return n.toFixed(0);
}

// Reconstruct the volume-weighted average entry price of the currently-open
// hedge short by replaying hedge_open/hedge_close ledger entries in order.
function computeHedgeEntryAvg(entries: LedgerEntry[]): number {
  let qty = 0;
  let weighted = 0;
  const sorted = [...entries].filter((e) => e.sleeve === 'hedge')
    .sort((a, b) => a.ts.localeCompare(b.ts));
  for (const e of sorted) {
    if (e.type === 'hedge_open') {
      const px = e.entry_price_usd ?? e.price_usd;
      const newQty = qty + e.dog_qty;
      if (newQty > 0) weighted = ((weighted) + px * e.dog_qty);
      qty = newQty;
    } else if (e.type === 'hedge_close') {
      if (qty > 0) {
        const fraction = Math.min(e.dog_qty, qty) / qty;
        weighted = weighted * (1 - fraction);
        qty -= Math.min(e.dog_qty, qty);
        if (qty < 1e-9) { qty = 0; weighted = 0; }
      }
    }
  }
  return qty > 0 ? weighted / qty : 0;
}
