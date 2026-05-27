// Thin layer on top of KrakenBridge that gracefully falls back to a SIMULATED
// fill when the kraken CLI binary is not available on the host. This lets the
// whole MarketMind flow run end-to-end during demo / development before the
// real CLI is installed, while real Kraken calls "just work" once it is.

import { KrakenBridge, KrakenError } from './kraken.js';
import type { LedgerEntry, SleeveName, LedgerEntryType } from './sleeve.js';

export type ExecuteBuyArgs = {
  symbol: string;          // e.g. 'DOG/USD'
  usd_amount: number;
  price_usd: number;       // reference price (used for simulated fill + ledger record)
  sleeve: SleeveName;
  type: LedgerEntryType;
  ref?: string;
};

export type ExecuteSellArgs = {
  symbol: string;
  dog_qty: number;
  price_usd: number;
  sleeve: SleeveName;
  type: LedgerEntryType;
  ref?: string;
};

export type ExecuteResult = {
  entry: LedgerEntry;
  simulated: boolean;
};

export class KrakenExecutor {
  private probed = false;
  private krakenAvailable = false;

  constructor(private bridge: KrakenBridge) {}

  // Asks the bridge itself to report version — works for both native and wsl
  // modes, locale-independent, and naturally fails closed when the binary is
  // missing (no Windows-vs-Unix string matching).
  private async probe(): Promise<boolean> {
    if (this.probed) return this.krakenAvailable;
    this.probed = true;
    try {
      const r = await this.bridge.version();
      const v = (r.version ?? '').toLowerCase();
      this.krakenAvailable = v.startsWith('kraken ') || /^\d/.test(v);
    } catch {
      this.krakenAvailable = false;
    }
    return this.krakenAvailable;
  }

  async buy(args: ExecuteBuyArgs): Promise<ExecuteResult> {
    const dogQty = args.usd_amount / args.price_usd;
    const ts = new Date().toISOString();
    let simulated = !(await this.probe());
    if (!simulated) {
      try {
        await this.bridge.paperBuy({
          symbol: args.symbol,
          side: 'long',
          size: dogQty,
          type: 'market',
        });
      } catch (err) {
        simulated = shouldSimulate(err);
        if (!simulated) throw err;
      }
    }
    const entry: LedgerEntry = {
      ts,
      type: args.type,
      sleeve: args.sleeve,
      side: 'buy',
      dog_qty: round6(dogQty),
      usd_amount: round2(args.usd_amount),
      price_usd: args.price_usd,
      source: simulated ? 'simulated' : 'kraken',
      ...(args.ref ? { ref: args.ref } : {}),
    };
    return { entry, simulated };
  }

  async sell(args: ExecuteSellArgs): Promise<ExecuteResult> {
    const ts = new Date().toISOString();
    let simulated = !(await this.probe());
    if (!simulated) {
      try {
        await this.bridge.paperSell({
          symbol: args.symbol,
          side: 'short',
          size: args.dog_qty,
          type: 'market',
        });
      } catch (err) {
        simulated = shouldSimulate(err);
        if (!simulated) throw err;
      }
    }
    const usd = args.dog_qty * args.price_usd;
    const entry: LedgerEntry = {
      ts,
      type: args.type,
      sleeve: args.sleeve,
      side: 'sell',
      dog_qty: round6(args.dog_qty),
      usd_amount: round2(usd),
      price_usd: args.price_usd,
      source: simulated ? 'simulated' : 'kraken',
      ...(args.ref ? { ref: args.ref } : {}),
    };
    return { entry, simulated };
  }

  // ── Defensive hedge (Kraken Futures paper) ──────────────────────────────
  // openShort: opens a short on a futures contract (e.g. PF_DOGUSD). dog_qty
  // is computed from notional USD ÷ price. Records a hedge_open ledger entry.
  // The HEDGE sleeve invariant is enforced by computeSleeveBalances.

  // Tracks symbols we've already configured leverage on this process, so we
  // don't issue the same set-leverage call before every order.
  private leveragePrimed = new Set<string>();

  async openShort(args: { futures_symbol: string; notional_usd: number; price_usd: number; leverage?: number; ref?: string }): Promise<ExecuteResult> {
    const leverage = args.leverage ?? 1;
    const dogQty = args.notional_usd / args.price_usd;
    const collateral = args.notional_usd / leverage;
    const ts = new Date().toISOString();
    let simulated = !(await this.probe());
    if (!simulated) {
      try {
        // Set leverage preference once per (symbol, process). Required by
        // Kraken Futures before any order is accepted.
        const key = args.futures_symbol + '@' + leverage;
        if (!this.leveragePrimed.has(key)) {
          await this.bridge.futuresPaperSetLeverage(args.futures_symbol, leverage);
          this.leveragePrimed.add(key);
        }
        await this.bridge.futuresPaperSell(args.futures_symbol, dogQty);
      } catch (err) {
        simulated = shouldSimulate(err);
        if (!simulated) throw err;
      }
    }
    const entry: LedgerEntry = {
      ts,
      type: 'hedge_open',
      sleeve: 'hedge',
      side: 'sell',
      dog_qty: round6(dogQty),
      usd_amount: round2(args.notional_usd),
      price_usd: args.price_usd,
      source: simulated ? 'simulated' : 'kraken',
      collateral_usd: round2(collateral),
      leverage,
      entry_price_usd: args.price_usd,
      ...(args.ref ? { ref: args.ref } : {}),
    };
    return { entry, simulated };
  }

  async closeShort(args: { futures_symbol: string; dog_qty: number; price_usd: number; ref?: string }): Promise<ExecuteResult> {
    const ts = new Date().toISOString();
    let simulated = !(await this.probe());
    if (!simulated) {
      try {
        await this.bridge.futuresPaperBuy(args.futures_symbol, args.dog_qty);
      } catch (err) {
        simulated = shouldSimulate(err);
        if (!simulated) throw err;
      }
    }
    const entry: LedgerEntry = {
      ts,
      type: 'hedge_close',
      sleeve: 'hedge',
      side: 'buy',
      dog_qty: round6(args.dog_qty),
      usd_amount: round2(args.dog_qty * args.price_usd),
      price_usd: args.price_usd,
      source: simulated ? 'simulated' : 'kraken',
      ...(args.ref ? { ref: args.ref } : {}),
    };
    return { entry, simulated };
  }
}

// True when the failure looks like "kraken CLI not installed" — anything else
// we re-throw so the user sees real errors (auth, network, parse, etc).
function shouldSimulate(err: unknown): boolean {
  if (err instanceof KrakenError) {
    const s = `${err.message} ${err.stderr}`.toLowerCase();
    return s.includes('enoent') || s.includes('not recognized') || s.includes('not found');
  }
  const e = err as NodeJS.ErrnoException;
  if (e?.code === 'ENOENT') return true;
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  return msg.includes('enoent') || msg.includes('not recognized') || msg.includes('not found');
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
function round6(n: number): number { return Math.round(n * 1e6) / 1e6; }
