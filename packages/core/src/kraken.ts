import { execa } from 'execa';
import type { KrakenMode, MarketSnapshot, OrderBook, OrderBookEntry, OHLCCandle, PaperStatus, TradeOrder } from './types.js';

export type KrakenBridgeOpts = {
  mode?: KrakenMode;
  bin?: string;
  cwd?: string;
};

export class KrakenError extends Error {
  constructor(public cmd: string, public exitCode: number, public stderr: string, message: string) {
    super(message);
    this.name = 'KrakenError';
  }
}

export class KrakenBridge {
  private mode: KrakenMode;
  private bin: string;
  private cwd: string | undefined;

  constructor(opts: KrakenBridgeOpts = {}) {
    this.mode = opts.mode ?? ((process.env.KRAKEN_CLI_MODE as KrakenMode | undefined) ?? 'wsl');
    this.bin = opts.bin ?? process.env.KRAKEN_BIN ?? 'kraken';
    this.cwd = opts.cwd;
  }

  private resolveCmd(args: string[]): { file: string; argv: string[] } {
    if (this.mode === 'wsl') {
      return { file: 'wsl', argv: ['-e', this.bin, ...args] };
    }
    return { file: this.bin, argv: args };
  }

  async run<T = unknown>(args: string[]): Promise<T> {
    const { file, argv } = this.resolveCmd([...args, '-o', 'json']);
    const result = await execa(file, argv, { ...(this.cwd ? { cwd: this.cwd } : {}), reject: false });
    if (result.exitCode !== 0) {
      throw new KrakenError(
        [file, ...argv].join(' '),
        result.exitCode ?? -1,
        result.stderr ?? '',
        `kraken exited with ${result.exitCode}: ${result.stderr?.slice(0, 200) ?? '<no stderr>'}`,
      );
    }
    try {
      return JSON.parse(result.stdout) as T;
    } catch (e) {
      throw new KrakenError(
        [file, ...argv].join(' '),
        0,
        result.stdout ?? '',
        `failed to parse JSON output: ${(e as Error).message}`,
      );
    }
  }

  async version(): Promise<{ version: string }> {
    const { file, argv } = this.resolveCmd(['--version']);
    const result = await execa(file, argv, { reject: false });
    return { version: (result.stdout || result.stderr || 'unknown').trim() };
  }

  // ── Market Data ──

  async ticker(symbol: string): Promise<MarketSnapshot> {
    const raw = await this.run<Record<string, unknown>>(['ticker', symbol]);
    return normalizeTicker(symbol, raw);
  }

  // Just the last-trade price for a Kraken pair. Used as the *authoritative*
  // CEX price source for arbitrage and live mark — bypasses the dogdata
  // aggregator. Returns null if the call fails or the response shape is
  // unexpected (caller can fall back).
  async tickerLastPrice(symbol: string): Promise<number | null> {
    try {
      const raw = await this.run<Record<string, unknown>>(['ticker', symbol]);
      // Kraken returns `{ "<SYMBOL>": { a, b, c, h, l, o, p, t, v } }` where
      // `c` is `[lastPrice, lotVolume]`. Some response shapes wrap differently;
      // unwrap defensively.
      let inner: unknown = raw[symbol];
      if (!inner || typeof inner !== 'object') {
        inner = Object.values(raw).find((v) => v && typeof v === 'object');
      }
      if (!inner || typeof inner !== 'object') return null;
      const obj = inner as Record<string, unknown>;
      const c = obj['c'];
      if (Array.isArray(c) && c[0] !== undefined) {
        const n = Number(c[0]);
        if (Number.isFinite(n) && n > 0) return n;
      }
      const fallback = pickNumber(obj, 'last', 'close', 'price');
      return fallback > 0 ? fallback : null;
    } catch {
      return null;
    }
  }

  async orderbook(symbol: string, count = 20): Promise<OrderBook> {
    const raw = await this.run<Record<string, unknown>>(['orderbook', symbol, '--count', String(count)]);
    return normalizeOrderBook(symbol, raw);
  }

  async ohlc(symbol: string, interval = 60): Promise<OHLCCandle[]> {
    const raw = await this.run<Record<string, unknown>>(['ohlc', symbol, '--interval', String(interval)]);
    return normalizeOHLC(symbol, raw);
  }

  async recentTrades(symbol: string, count = 50): Promise<Record<string, unknown>[]> {
    const raw = await this.run<Record<string, unknown>>(['trades', symbol, '--count', String(count)]);
    const trades = raw['trades'] ?? raw['data'] ?? raw;
    return Array.isArray(trades) ? trades as Record<string, unknown>[] : [];
  }

  async spread(symbol: string): Promise<{ bid: number; ask: number; spread: number }> {
    const raw = await this.run<Record<string, unknown>>(['spread', symbol]);
    return {
      bid: pickNumber(raw, 'bid'),
      ask: pickNumber(raw, 'ask'),
      spread: pickNumber(raw, 'spread'),
    };
  }

  // ── Paper Trading ──

  async paperInit(balance: number, currency = 'USD'): Promise<unknown> {
    return this.run(['paper', 'init', '--balance', String(balance), '--currency', currency]);
  }

  async paperStatus(): Promise<PaperStatus> {
    const raw = await this.run<Record<string, unknown>>(['paper', 'status']);
    return normalizePaperStatus(raw);
  }

  async paperBalance(): Promise<Record<string, unknown>> {
    return this.run(['paper', 'balance']);
  }

  async paperPositions(): Promise<Record<string, unknown>[]> {
    const raw = await this.run<Record<string, unknown>>(['paper', 'positions']);
    const positions = raw['positions'] ?? raw['data'] ?? raw;
    return Array.isArray(positions) ? positions as Record<string, unknown>[] : [];
  }

  async paperHistory(): Promise<Record<string, unknown>[]> {
    const raw = await this.run<Record<string, unknown>>(['paper', 'history']);
    const history = raw['history'] ?? raw['trades'] ?? raw['data'] ?? raw;
    return Array.isArray(history) ? history as Record<string, unknown>[] : [];
  }

  async paperOrders(): Promise<Record<string, unknown>[]> {
    const raw = await this.run<Record<string, unknown>>(['paper', 'orders']);
    const orders = raw['orders'] ?? raw['data'] ?? raw;
    return Array.isArray(orders) ? orders as Record<string, unknown>[] : [];
  }

  async paperReset(): Promise<unknown> {
    return this.run(['paper', 'reset']);
  }

  async paperBuy(order: TradeOrder): Promise<unknown> {
    return this.executeOrder('buy', order);
  }

  async paperSell(order: TradeOrder): Promise<unknown> {
    return this.executeOrder('sell', order);
  }

  private async executeOrder(action: 'buy' | 'sell', order: TradeOrder): Promise<unknown> {
    const args = ['paper', action, order.symbol, String(order.size), '--type', order.type];
    if (order.type === 'limit' && order.price !== undefined) {
      args.push('--price', String(order.price));
    }
    return this.run(args);
  }

  // ── Futures Paper (Kraken Futures simulated; no real money) ─────────────
  // Used for defensive hedging — opening short positions on DOG perpetual
  // (PF_DOGUSD) to protect HODL gains after a strong pump.

  async futuresPaperInit(balance: number, currency = 'USD'): Promise<unknown> {
    return this.run(['futures', 'paper', 'init', '--balance', String(balance), '--currency', currency]);
  }

  async futuresPaperStatus(): Promise<Record<string, unknown>> {
    return this.run(['futures', 'paper', 'status']);
  }

  async futuresPaperBalance(): Promise<Record<string, unknown>> {
    return this.run(['futures', 'paper', 'balance']);
  }

  async futuresPaperPositions(): Promise<Record<string, unknown>[]> {
    const raw = await this.run<Record<string, unknown>>(['futures', 'paper', 'positions']);
    const positions = raw['positions'] ?? raw['data'] ?? raw;
    return Array.isArray(positions) ? positions as Record<string, unknown>[] : [];
  }

  // Set leverage preference for a futures symbol. Required ONCE per symbol
  // before any order can be placed (Kraken validates and rejects unleveraged
  // submissions otherwise). Idempotent.
  async futuresPaperSetLeverage(symbol: string, leverage: number): Promise<unknown> {
    return this.run(['futures', 'paper', 'set-leverage', symbol, String(leverage)]);
  }

  // Open a short on a futures contract (e.g. symbol='PF_DOGUSD'). Market order
  // by default so the demo doesn't need to manage limit-order fills. Caller
  // must have set leverage via futuresPaperSetLeverage at least once.
  async futuresPaperSell(symbol: string, size: number, type: 'market' | 'limit' = 'market', price?: number): Promise<unknown> {
    const args = ['futures', 'paper', 'sell', symbol, String(size), '--type', type];
    if (type === 'limit' && price !== undefined) args.push('--price', String(price));
    return this.run(args);
  }

  // Cover (close) a short by buying the same size back.
  async futuresPaperBuy(symbol: string, size: number, type: 'market' | 'limit' = 'market', price?: number): Promise<unknown> {
    const args = ['futures', 'paper', 'buy', symbol, String(size), '--type', type];
    if (type === 'limit' && price !== undefined) args.push('--price', String(price));
    return this.run(args);
  }
}

// ── Normalizers ──

function pickNumber(o: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && !Number.isNaN(Number(v))) return Number(v);
  }
  return 0;
}

function normalizeTicker(symbol: string, raw: Record<string, unknown>): MarketSnapshot {
  return {
    symbol,
    last: pickNumber(raw, 'last', 'close', 'price'),
    bid: pickNumber(raw, 'bid'),
    ask: pickNumber(raw, 'ask'),
    vol_24h: pickNumber(raw, 'volume', 'vol_24h', 'volume_24h'),
    change_24h_pct: pickNumber(raw, 'change_pct', 'change_24h_pct'),
    asOf: new Date().toISOString(),
  };
}

function normalizeOrderBook(symbol: string, raw: Record<string, unknown>): OrderBook {
  // Kraken CLI returns `{ "<SYMBOL>": { bids, asks } }`. Unwrap if needed.
  let root: Record<string, unknown> = raw;
  const wrapped = raw[symbol];
  if (wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped)) {
    root = wrapped as Record<string, unknown>;
  } else if (!raw['bids'] && !raw['asks']) {
    // try the first object value as a last resort
    const first = Object.values(raw).find((v) => v && typeof v === 'object' && !Array.isArray(v));
    if (first) root = first as Record<string, unknown>;
  }
  const parseSide = (arr: unknown): OrderBookEntry[] => {
    if (!Array.isArray(arr)) return [];
    return arr.map((entry: unknown) => {
      if (Array.isArray(entry)) {
        return { price: Number(entry[0]), volume: Number(entry[1]) };
      }
      const e = entry as Record<string, unknown>;
      return { price: Number(e['price'] ?? 0), volume: Number(e['volume'] ?? e['qty'] ?? 0) };
    });
  };
  // Kraken returns bids descending (best bid first) and asks ascending (best ask first).
  return {
    symbol,
    bids: parseSide(root['bids']),
    asks: parseSide(root['asks']),
    asOf: new Date().toISOString(),
  };
}

function normalizeOHLC(symbol: string, raw: Record<string, unknown>): OHLCCandle[] {
  // Kraken CLI returns `{ "<SYMBOL>": [[ts,o,h,l,c,vwap,vol,count], ...] }`.
  // Unwrap by symbol first, then fall back to known property names.
  let candles: unknown = raw[symbol] ?? raw['candles'] ?? raw['data'] ?? raw['ohlc'];
  if (!Array.isArray(candles)) {
    // Try the first array value among the object's properties.
    const firstArr = Object.values(raw).find((v) => Array.isArray(v));
    if (Array.isArray(firstArr)) candles = firstArr;
  }
  if (!Array.isArray(candles)) return [];
  return candles.map((c: unknown) => {
    if (Array.isArray(c)) {
      return { time: Number(c[0]), open: Number(c[1]), high: Number(c[2]), low: Number(c[3]), close: Number(c[4]), volume: Number(c[5] ?? 0) };
    }
    const e = c as Record<string, unknown>;
    return {
      time: Number(e['time'] ?? e['timestamp'] ?? 0),
      open: Number(e['open'] ?? 0),
      high: Number(e['high'] ?? 0),
      low: Number(e['low'] ?? 0),
      close: Number(e['close'] ?? 0),
      volume: Number(e['volume'] ?? 0),
    };
  });
}

function normalizePaperStatus(raw: Record<string, unknown>): PaperStatus {
  const positions: PaperStatus['positions'] = {};
  const positionsRaw = (raw['positions'] ?? {}) as Record<string, Record<string, unknown>>;
  for (const [symbol, p] of Object.entries(positionsRaw)) {
    positions[symbol] = {
      qty: pickNumber(p, 'qty', 'size'),
      avg_price: pickNumber(p, 'avg_price', 'avg'),
      mark_price: pickNumber(p, 'mark_price', 'mark'),
      pnl: pickNumber(p, 'pnl', 'unrealized_pnl'),
    };
  }
  return {
    cash: pickNumber(raw, 'cash', 'balance'),
    positions,
    totalEquity: pickNumber(raw, 'total_equity', 'equity', 'total'),
    asOf: new Date().toISOString(),
  };
}
