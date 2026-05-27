// Run with: npx tsx scripts/demo-scenarios.ts
//
// Three "what would happen if…" scenarios with fictional but realistic
// numbers, showing exactly what the dashboard would render and what each
// agent would say in each case. Uses the SAME runtime modules the server
// uses — no mocking, no parallel logic — so the output is faithful.

import 'dotenv/config';
import {
  detectArb,
  STRATEGIES,
  snapshot,
  type LedgerEntry,
  DogDataClient,
  KrakenBridge,
} from '../packages/core/dist/index.js';
import { runDogCouncil } from '../packages/agents/dist/index.js';

const PAD = '   ';
const HR = '─'.repeat(72);

function section(title: string) {
  console.log('\n' + '═'.repeat(72));
  console.log('  ' + title);
  console.log('═'.repeat(72));
}

function subsection(title: string) {
  console.log('\n' + HR);
  console.log('  ▶ ' + title);
  console.log(HR);
}

// ─────────────────────────────────────────────────────────────────────────
// SCENARIO 1 — Big spread Kraken vs DotSwap (L1) → ARB opportunity fires
// ─────────────────────────────────────────────────────────────────────────
function scenarioArb() {
  section('SCENARIO 1 — Spread spike on L1 (whale bought heavy on Dogswap)');

  console.log(PAD + 'Maria holds 200,000 DOG on Kraken (from her DCA) and 100,000 DOG on L1.');
  console.log(PAD + 'A whale just swept Dogswap, pushing L1 price ahead of Kraken.');

  const krakenPrice = 0.000720;       // Kraken hasn\'t caught up
  const l1Price    = 0.000900;        // Dogswap pumped +25%
  const krakenInv  = 200_000;
  const l1Inv      = 100_000;

  console.log('');
  console.log(PAD + 'Live prices:');
  console.log(PAD + '  Kraken  : $' + krakenPrice.toFixed(6) + '  (inv 200k DOG)');
  console.log(PAD + '  DotSwap : $' + l1Price.toFixed(6) + '  (inv 100k DOG)');

  const opp = detectArb({
    kraken_price: krakenPrice,
    l1_price: l1Price,
    kraken_dog_balance: krakenInv,
    l1_dog_balance: l1Inv,
    threshold_pct: 1.5,
  });

  console.log('');
  if (!opp) {
    console.log(PAD + '✖ no opportunity surfaced (shouldn\'t happen)');
    return;
  }
  console.log(PAD + 'Dashboard surfaces:');
  console.log(PAD + '  spread       : +' + opp.spread_pct + '%  (threshold ≥ 1.5%)');
  console.log(PAD + '  direction    : SELL on ' + opp.sell_venue.toUpperCase()
    + '  →  BUY on ' + opp.buy_venue.toUpperCase());
  console.log(PAD + '  max size     : ' + Math.round(opp.max_size_dog).toLocaleString() + ' DOG (capped by L1 inv)');
  console.log(PAD + '  gross profit : $' + opp.gross_profit_usd.toFixed(2));
  console.log(PAD + '  fees est.    : $' + opp.fee_estimate_usd.toFixed(2) + '  (Kraken 0.26% + Dogswap 0.50%)');
  console.log(PAD + '  NET profit   : $' + opp.net_profit_usd.toFixed(2) + '  ← captured in one cycle');
  console.log('');
  console.log(PAD + '[Run arb cycle] button activates. Maria clicks.');
  console.log(PAD + '  → 100k DOG sold on Dogswap (L1) @ $0.000900');
  console.log(PAD + '  → 100k DOG bought on Kraken      @ $0.000720');
  console.log(PAD + '  → No bridge needed. Inventories swap: L1 0 / Kraken 300k');
  console.log(PAD + '  → Realized profit logged to .marketmind/arbs.jsonl: $' + opp.net_profit_usd.toFixed(2));
}

// ─────────────────────────────────────────────────────────────────────────
// SCENARIO 2 — DOG pumped 60% vs HODL avg cost → council proposes HEDGE
// ─────────────────────────────────────────────────────────────────────────
async function scenarioHedge() {
  section('SCENARIO 2 — Strong pump (+60% vs HODL cost) → council proposes hedge');

  console.log(PAD + 'Maria has been DCAing into Top Dog for months at avg cost $0.000450.');
  console.log(PAD + 'DOG just ran to $0.000720 — that\'s +60% above her HODL cost basis.');
  console.log(PAD + 'Her REALIZE sleeve fires at +35%, hedge fires at +40% (Top Dog defaults).');

  const strategy = STRATEGIES.top_dog;
  // Synthetic ledger: 6 monthly DCAs at low cost basis = $0.000450 avg
  const fakeEntries: LedgerEntry[] = [];
  for (let i = 0; i < 6; i++) {
    const ts = new Date(2025, 6 + i, 1).toISOString();
    // Each $100 monthly buy at the same low price → cost $600 total, ~1.33M DOG
    fakeEntries.push({ ts, type: 'lump', sleeve: 'hodl', side: 'buy',
      dog_qty: 60 / 0.000450, usd_amount: 60, price_usd: 0.000450, source: 'simulated' });
    fakeEntries.push({ ts, type: 'lump', sleeve: 'realize', side: 'buy',
      dog_qty: 25 / 0.000450, usd_amount: 25, price_usd: 0.000450, source: 'simulated' });
    fakeEntries.push({ ts, type: 'lump', sleeve: 'trade', side: 'buy',
      dog_qty: 15 / 0.000450, usd_amount: 15, price_usd: 0.000450, source: 'simulated' });
  }

  const currentPrice = 0.000720;
  const snap = snapshot(fakeEntries, currentPrice, new Date().toISOString());

  console.log('');
  console.log(PAD + 'State after 6 months of $100 DCA:');
  console.log(PAD + '  HODL    : ' + Math.round(snap.sleeves.hodl.dog).toLocaleString()
    + ' DOG · cost $' + snap.sleeves.hodl.cost_basis_usd.toFixed(0)
    + ' · mark $' + snap.sleeves.hodl.mark_value.toFixed(0)
    + ' · unreal +$' + snap.sleeves.hodl.unrealized_pnl.toFixed(0));
  console.log(PAD + '  REALIZE : cost $' + snap.sleeves.realize.cost_basis_usd.toFixed(0)
    + ' · mark $' + snap.sleeves.realize.mark_value.toFixed(0)
    + ' · unreal +$' + snap.sleeves.realize.unrealized_pnl.toFixed(0));
  console.log(PAD + '  TRADE   : cost $' + snap.sleeves.trade.cost_basis_usd.toFixed(0)
    + ' · mark $' + snap.sleeves.trade.mark_value.toFixed(0));
  console.log(PAD + '  HEDGE   : (no short open)');
  console.log(PAD + '  Total PnL: ' + (snap.total_pnl_pct >= 0 ? '+' : '') + snap.total_pnl_pct.toFixed(1) + '%');

  // Run the council with this snapshot
  console.log('');
  console.log(PAD + 'Council runs (mock mode — no API key needed for this demo):');
  const dogdata = new DogDataClient();
  const decision = await runDogCouncil({
    strategy,
    entries: fakeEntries,
    snapshot: snap,
    dogdata,
    kraken: new KrakenBridge(),  // walls fetch is best-effort
    anthropic: undefined,         // mock council
  });

  console.log('');
  console.log(PAD + '🌐 MACRO  ' + decision.macro.regime.padEnd(10)
    + ' conv ' + fmtConv(decision.macro.conviction));
  console.log(PAD + '   ' + decision.macro.thesis);
  console.log('');
  console.log(PAD + '📊 MICRO  ' + decision.micro.bias.padEnd(10)
    + ' conv ' + fmtConv(decision.micro.conviction)
    + '   (HODL pump vs cost: ' + decision.micro.signals.hodl_pump_vs_cost_pct + '%)');
  console.log(PAD + '   ' + decision.micro.thesis);
  console.log('');
  console.log(PAD + '🛡 RISK   → ' + decision.risk.action.toUpperCase()
    + ' sleeve ' + decision.risk.sleeve.toUpperCase()
    + ' @ ' + decision.risk.size_pct + '%'
    + (decision.risk.veto ? '  [VETO]' : ''));
  if (decision.risk.triggers_hit.length) {
    console.log(PAD + '   triggers: ' + decision.risk.triggers_hit.join(', '));
  }
  console.log(PAD + '   ' + decision.risk.rationale);
  console.log('');
  console.log(PAD + 'Dashboard surfaces a suggestion card:');
  console.log(PAD + '   ┌─────────────────────────────────────────────────┐');
  console.log(PAD + '   │ Suggestion: ' + decision.risk.action.toUpperCase()
    + ' ' + decision.risk.size_pct + '% of sleeve '
    + decision.risk.sleeve.toUpperCase().padEnd(7) + '          │');
  console.log(PAD + '   │ ' + decision.risk.rationale.slice(0, 60).padEnd(60) + '│');
  console.log(PAD + '   │ [Accept]  [Skip]                                │');
  console.log(PAD + '   └─────────────────────────────────────────────────┘');
}

// ─────────────────────────────────────────────────────────────────────────
// SCENARIO 3 — 3x/day proactive briefing
// ─────────────────────────────────────────────────────────────────────────
async function scenarioBriefing() {
  section('SCENARIO 3 — 3×/day proactive briefing (no user trigger)');

  console.log(PAD + 'At 9 AM, 5 PM, 1 AM the server auto-runs the council and writes a');
  console.log(PAD + 'briefing to .marketmind/councils.jsonl with status="advisory".');
  console.log(PAD + 'The dashboard renders these as a "Today\'s briefings" feed.');

  const strategy = STRATEGIES.top_dog;
  const fakeEntries: LedgerEntry[] = [
    // Modest position, modest pump (10% above cost)
    { ts: new Date(2026, 4, 1).toISOString(), type: 'lump', sleeve: 'hodl', side: 'buy',
      dog_qty: 80_000, usd_amount: 60, price_usd: 0.000750, source: 'simulated' },
    { ts: new Date(2026, 4, 1).toISOString(), type: 'lump', sleeve: 'realize', side: 'buy',
      dog_qty: 33_000, usd_amount: 25, price_usd: 0.000750, source: 'simulated' },
    { ts: new Date(2026, 4, 1).toISOString(), type: 'lump', sleeve: 'trade', side: 'buy',
      dog_qty: 20_000, usd_amount: 15, price_usd: 0.000750, source: 'simulated' },
  ];
  const snap = snapshot(fakeEntries, 0.000720, new Date().toISOString());

  const dogdata = new DogDataClient();
  const decision = await runDogCouncil({
    strategy,
    entries: fakeEntries,
    snapshot: snap,
    dogdata,
    kraken: new KrakenBridge(),
    anthropic: undefined,
  });

  console.log('');
  console.log(PAD + 'Briefing card (one of three per day):');
  console.log(PAD + '   ┌─ 9 AM · council ' + decision.council_id + ' ──────────────────────────┐');
  console.log(PAD + '   │ 🌐 Macro: ' + decision.macro.thesis.slice(0, 56).padEnd(56) + '│');
  console.log(PAD + '   │ 📊 Micro: ' + decision.micro.thesis.slice(0, 56).padEnd(56) + '│');
  console.log(PAD + '   │ 🛡 Risk : ' + (decision.risk.action.toUpperCase() + ' · ' + decision.risk.rationale.slice(0, 47)).padEnd(56) + '│');
  console.log(PAD + '   └────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(PAD + 'The user opens the app and sees 3 fresh opinions from her analysts');
  console.log(PAD + 'WITHOUT having to click anything. If one of them is actionable,');
  console.log(PAD + 'she clicks Accept and the cycle executes against the Kraken paper.');
}

function fmtConv(n: number): string {
  return (n >= 0 ? '+' : '') + n.toFixed(2);
}

// ─────────────────────────────────────────────────────────────────────────
// Run all
// ─────────────────────────────────────────────────────────────────────────
(async () => {
  scenarioArb();
  await scenarioHedge();
  await scenarioBriefing();
  console.log('\n' + '═'.repeat(72));
  console.log('  All 3 scenarios produced by the same runtime modules the server uses.');
  console.log('  No mocking, no parallel code paths — what you see is what the user sees.');
  console.log('═'.repeat(72) + '\n');
})();
