// Backtest engine — replays a plan over historical OHLC candles to compute
// what each strategy would have delivered (including realize triggers + hedge
// open/close lifecycle). Pure function; no side effects, no I/O.

import type { OHLCCandle } from './types.js';
import type { StrategyPreset, AllocationMode, DayOfWeek } from './sleeve.js';
import { splitDCA } from './strategies.js';

export type BacktestPlan = {
  mode: AllocationMode;
  amount_usd: number;
  // weekly:
  buys_per_week?: 1 | 2 | 3;
  days_of_week?: DayOfWeek[];
  // monthly:
  day_of_month?: number;
};

export type BacktestResult = {
  strategy_id: string;
  start_ts: number;
  end_ts: number;
  days: number;
  start_price: number;
  end_price: number;
  buy_dog_price_change_pct: number;     // pure HODL benchmark
  // Plan summary
  total_invested: number;
  buys_count: number;
  realize_fires: number;
  hedge_opens: number;
  hedge_closes: number;
  hedge_pnl: number;                    // realized PnL from hedge cycles
  // Final sleeve state (mark-to-market at end_price)
  hodl_dog: number; hodl_cost: number;
  realize_dog: number; realize_cost: number; realize_realized: number;
  trade_dog: number; trade_cost: number;
  // Aggregate
  cash_realized: number;                // from realize sells + hedge closes
  final_mark_spot: number;
  total_pnl_usd: number;                // (mark + cash_realized + hedge_pnl) − total_invested
  total_pnl_pct: number;
};

const DAY_NAMES: DayOfWeek[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function runBacktest(strategy: StrategyPreset, candles: OHLCCandle[], plan: BacktestPlan): BacktestResult {
  if (candles.length === 0) {
    return emptyResult(strategy.id);
  }
  const sorted = [...candles].sort((a, b) => a.time - b.time);
  const start = sorted[0]!;
  const end = sorted[sorted.length - 1]!;

  let hodl = { dog: 0, cost: 0 };
  let realize = { dog: 0, cost: 0, realized: 0 };
  let trade = { dog: 0, cost: 0 };
  let hedge = { short_qty: 0, entry_avg: 0, collateral: 0 };
  let cashRealized = 0;
  let hedgePnl = 0;
  let totalInvested = 0;
  let buysCount = 0;
  let realizeFires = 0;
  let hedgeOpens = 0;
  let hedgeCloses = 0;

  const startDate = new Date(start.time * 1000);
  for (const candle of sorted) {
    const price = candle.close;
    const date = new Date(candle.time * 1000);

    // ── 1) Scheduled buy? ─────────────────────────────────────────────
    if (shouldBuy(plan, date, startDate)) {
      const split = splitDCA(strategy, plan.amount_usd);
      for (const sleeve of ['hodl', 'realize', 'trade'] as const) {
        const usd = split[sleeve];
        if (usd <= 0) continue;
        const dog = usd / price;
        if (sleeve === 'hodl') { hodl.dog += dog; hodl.cost += usd; }
        else if (sleeve === 'realize') { realize.dog += dog; realize.cost += usd; }
        else { trade.dog += dog; trade.cost += usd; }
      }
      totalInvested += plan.amount_usd;
      buysCount++;
    }

    // ── 2) REALIZE trigger ────────────────────────────────────────────
    if (realize.dog > 0) {
      const avg = realize.cost / realize.dog;
      const pumpPct = ((price - avg) / avg) * 100;
      if (pumpPct >= strategy.realize_trigger_pct) {
        const sellQty = realize.dog * 0.5;
        const proceeds = sellQty * price;
        const cost = avg * sellQty;
        realize.realized += proceeds - cost;
        cashRealized += proceeds;
        realize.cost -= cost;
        realize.dog -= sellQty;
        realizeFires++;
      }
    }

    // ── 3) HEDGE open / close / stop ──────────────────────────────────
    if (strategy.hedge_enabled && hodl.dog > 0) {
      const hodlAvg = hodl.cost / hodl.dog;
      const hodlPumpPct = ((price - hodlAvg) / hodlAvg) * 100;

      // Stop-loss first
      if (hedge.short_qty > 0 && hedge.entry_avg > 0 && price >= hedge.entry_avg * (1 + strategy.hedge_stop_pct / 100)) {
        const loss = (price - hedge.entry_avg) * hedge.short_qty;
        hedgePnl -= loss;
        hedge = { short_qty: 0, entry_avg: 0, collateral: 0 };
        hedgeCloses++;
      }
      // Close on retrace
      else if (hedge.short_qty > 0 && hodlPumpPct <= strategy.hedge_close_pct) {
        const gain = (hedge.entry_avg - price) * hedge.short_qty;
        hedgePnl += gain;
        hedge = { short_qty: 0, entry_avg: 0, collateral: 0 };
        hedgeCloses++;
      }
      // Open
      else if (hedge.short_qty === 0 && hodlPumpPct >= strategy.hedge_trigger_pct) {
        const notional = hodl.dog * price * (strategy.hedge_size_pct_of_hodl / 100);
        hedge.short_qty = notional / price;
        hedge.entry_avg = price;
        hedge.collateral = notional;
        hedgeOpens++;
      }
    }
  }

  const finalMarkSpot = (hodl.dog + realize.dog + trade.dog) * end.close;
  // If a hedge is still open at the end, mark its unrealized as if closed now.
  const openHedgePnl = hedge.short_qty > 0 && hedge.entry_avg > 0
    ? (hedge.entry_avg - end.close) * hedge.short_qty
    : 0;
  const totalPnlUsd = finalMarkSpot + cashRealized + hedgePnl + openHedgePnl - totalInvested;
  const totalPnlPct = totalInvested > 0 ? (totalPnlUsd / totalInvested) * 100 : 0;

  return {
    strategy_id: strategy.id,
    start_ts: start.time,
    end_ts: end.time,
    days: Math.max(1, Math.round((end.time - start.time) / 86400)),
    start_price: start.close,
    end_price: end.close,
    buy_dog_price_change_pct: ((end.close - start.close) / start.close) * 100,
    total_invested: round2(totalInvested),
    buys_count: buysCount,
    realize_fires: realizeFires,
    hedge_opens: hedgeOpens,
    hedge_closes: hedgeCloses,
    hedge_pnl: round2(hedgePnl + openHedgePnl),
    hodl_dog: round6(hodl.dog), hodl_cost: round2(hodl.cost),
    realize_dog: round6(realize.dog), realize_cost: round2(realize.cost), realize_realized: round2(realize.realized),
    trade_dog: round6(trade.dog), trade_cost: round2(trade.cost),
    cash_realized: round2(cashRealized),
    final_mark_spot: round2(finalMarkSpot),
    total_pnl_usd: round2(totalPnlUsd),
    total_pnl_pct: round2(totalPnlPct),
  };
}

function shouldBuy(plan: BacktestPlan, date: Date, startDate: Date): boolean {
  if (plan.mode === 'lump') {
    // Lump only fires on the very first candle
    return date.getTime() === startDate.getTime();
  }
  if (plan.mode === 'dca_monthly') {
    return date.getUTCDate() === (plan.day_of_month ?? 1);
  }
  // weekly DCA
  if (plan.mode === 'dca' && plan.days_of_week) {
    const dow = DAY_NAMES[date.getUTCDay()];
    return dow !== undefined && plan.days_of_week.includes(dow);
  }
  return false;
}

function emptyResult(strategyId: string): BacktestResult {
  return {
    strategy_id: strategyId, start_ts: 0, end_ts: 0, days: 0, start_price: 0, end_price: 0,
    buy_dog_price_change_pct: 0, total_invested: 0, buys_count: 0, realize_fires: 0,
    hedge_opens: 0, hedge_closes: 0, hedge_pnl: 0,
    hodl_dog: 0, hodl_cost: 0, realize_dog: 0, realize_cost: 0, realize_realized: 0,
    trade_dog: 0, trade_cost: 0, cash_realized: 0, final_mark_spot: 0,
    total_pnl_usd: 0, total_pnl_pct: 0,
  };
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
function round6(n: number): number { return Math.round(n * 1e6) / 1e6; }
