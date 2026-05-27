import type { LedgerEntry, PortfolioSnapshot, SleeveBalance, SleeveName } from './sleeve.js';
import { SLEEVES } from './sleeve.js';

// Per-sleeve running state. For long sleeves (hodl/trade/realize) `dog` is
// inventory and `cost` is total USD spent. For the short hedge sleeve, `dog`
// stores the open short size (positive), `cost` stores posted collateral, and
// `entryAvgPrice` carries the volume-weighted entry price of the short.
type Acc = {
  dog: number;
  cost: number;
  realized: number;
  // hedge-only:
  entryAvgPrice?: number;
};

// Average-cost PnL. Walks entries chronologically per sleeve.
// Long sleeves: buys add to inventory + cost; sells realize gain proportional to avg cost.
// Hedge sleeve: hedge_open (side=sell) opens/adds short at entry_price_usd, hedge_close
//   (side=buy) closes proportionally with realized = (entry_avg − close_price) × qty.
export function computeSleeveBalances(entries: LedgerEntry[]): Record<SleeveName, Acc> {
  const acc: Record<SleeveName, Acc> = {
    hodl: { dog: 0, cost: 0, realized: 0 },
    trade: { dog: 0, cost: 0, realized: 0 },
    realize: { dog: 0, cost: 0, realized: 0 },
    hedge: { dog: 0, cost: 0, realized: 0, entryAvgPrice: 0 },
  };
  const sorted = [...entries].sort((a, b) => a.ts.localeCompare(b.ts));
  for (const e of sorted) {
    const b = acc[e.sleeve];
    if (e.sleeve === 'hedge') {
      // ── HEDGE (short futures) ─────────────────────────────────────────
      if (e.type === 'hedge_open' && e.side === 'sell') {
        // Add to short position with volume-weighted avg entry price.
        const entryPx = e.entry_price_usd ?? e.price_usd;
        const collateral = e.collateral_usd ?? 0;
        const newTotalQty = b.dog + e.dog_qty;
        if (newTotalQty > 0) {
          const prevWeighted = (b.entryAvgPrice ?? 0) * b.dog;
          b.entryAvgPrice = (prevWeighted + entryPx * e.dog_qty) / newTotalQty;
        }
        b.dog = newTotalQty;
        b.cost += collateral; // posted margin
      } else if (e.type === 'hedge_close' && e.side === 'buy') {
        // Close (cover) part or all of the short at e.price_usd.
        if (b.dog > 0) {
          const qty = Math.min(e.dog_qty, b.dog);
          const avg = b.entryAvgPrice ?? e.price_usd;
          const realizedDelta = (avg - e.price_usd) * qty;
          b.realized += realizedDelta;
          // Release collateral proportional to closed fraction.
          const fractionClosed = qty / b.dog;
          b.cost -= b.cost * fractionClosed;
          b.dog -= qty;
          if (b.dog < 1e-9) {
            b.dog = 0;
            b.cost = 0;
            b.entryAvgPrice = 0;
          }
        }
      }
      continue;
    }
    // ── LONG SLEEVES (hodl/realize/trade) ──────────────────────────────
    if (e.side === 'buy') {
      b.dog += e.dog_qty;
      b.cost += e.usd_amount;
    } else {
      if (b.dog > 0) {
        const avg = b.cost / b.dog;
        const costOfSold = avg * Math.min(e.dog_qty, b.dog);
        b.realized += e.usd_amount - costOfSold;
        b.cost -= costOfSold;
        b.dog -= Math.min(e.dog_qty, b.dog);
        if (b.dog < 1e-12) {
          b.dog = 0;
          b.cost = 0;
        }
      }
    }
  }
  return acc;
}

export function snapshot(entries: LedgerEntry[], priceUsd: number, fetchedAt: string): PortfolioSnapshot {
  const balances = computeSleeveBalances(entries);
  const sleeves = {} as Record<SleeveName, SleeveBalance>;
  let totalDog = 0;
  let totalCost = 0;
  let totalRealized = 0;
  let totalMark = 0;

  for (const sleeve of SLEEVES) {
    const b = balances[sleeve];
    let mark: number;
    let unrealized: number;
    if (sleeve === 'hedge') {
      // Mark value of a short position is the unrealized PnL itself
      // (since the collateral, tracked separately as cost_basis_usd, is yours
      // regardless). Negative when price moved against the short.
      const avg = b.entryAvgPrice ?? priceUsd;
      mark = (avg - priceUsd) * b.dog;
      unrealized = mark;
      // total_dog excludes hedge short_qty so the "how much DOG do I own?"
      // figure stays semantically correct.
    } else {
      mark = b.dog * priceUsd;
      unrealized = mark - b.cost;
      totalDog += b.dog;
    }
    sleeves[sleeve] = {
      sleeve,
      dog: round6(sleeve === 'hedge' ? -b.dog : b.dog), // surface negative for shorts in UI
      cost_basis_usd: round2(b.cost),
      realized_pnl: round2(b.realized),
      mark_value: round2(mark),
      unrealized_pnl: round2(unrealized),
    };
    totalCost += b.cost;
    totalRealized += b.realized;
    totalMark += mark;
  }

  const totalUnrealized = totalMark - sumLongCosts(balances);
  const totalPnl = totalRealized + totalUnrealized;
  const totalInvested = sumLongCosts(balances) + totalRealized;
  const totalPnlPct = totalInvested > 0 ? (totalPnl / totalInvested) * 100 : 0;

  return {
    price_usd: priceUsd,
    fetched_at: fetchedAt,
    sleeves,
    total_dog: round6(totalDog),
    total_cost_basis: round2(totalCost),
    total_realized: round2(totalRealized),
    total_mark: round2(totalMark),
    total_unrealized: round2(totalUnrealized),
    total_pnl_pct: round2(totalPnlPct),
  };
}

function sumLongCosts(balances: Record<SleeveName, Acc>): number {
  return balances.hodl.cost + balances.trade.cost + balances.realize.cost;
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
function round6(n: number): number { return Math.round(n * 1e6) / 1e6; }
