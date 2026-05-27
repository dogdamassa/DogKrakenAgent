import type {
  CouncilDecision,
  MarketSnapshot,
  OrderBook,
  PaperStatus,
  OnChainState,
  DogStats,
  WhaleAlert,
  HolderConcentration,
  UTXODistribution,
  DogPrice,
  ForensicSummary,
  DogTransaction,
} from './types.js';

export class CouncilState {
  private snapshots = new Map<string, MarketSnapshot>();
  private orderbooks = new Map<string, OrderBook>();
  private decisions: CouncilDecision[] = [];
  private paper: PaperStatus | null = null;
  private maxHistory: number;

  // On-chain state
  private dogStats: DogStats | null = null;
  private whaleAlerts: WhaleAlert[] = [];
  private concentration: HolderConcentration | null = null;
  private utxoDistribution: UTXODistribution | null = null;
  private prices: DogPrice[] = [];
  private forensic: ForensicSummary | null = null;
  private recentTransactions: DogTransaction[] = [];

  constructor(opts: { maxHistory?: number } = {}) {
    this.maxHistory = opts.maxHistory ?? 50;
  }

  // ── Market data ──

  setSnapshot(snapshot: MarketSnapshot): void {
    this.snapshots.set(snapshot.symbol, snapshot);
  }

  getSnapshot(symbol: string): MarketSnapshot | undefined {
    return this.snapshots.get(symbol);
  }

  allSnapshots(): MarketSnapshot[] {
    return Array.from(this.snapshots.values());
  }

  setOrderBook(ob: OrderBook): void {
    this.orderbooks.set(ob.symbol, ob);
  }

  getOrderBook(symbol: string): OrderBook | undefined {
    return this.orderbooks.get(symbol);
  }

  // ── Paper trading ──

  setPaper(p: PaperStatus): void {
    this.paper = p;
  }

  getPaper(): PaperStatus | null {
    return this.paper;
  }

  // ── Decisions ──

  recordDecision(d: CouncilDecision): void {
    this.decisions.unshift(d);
    if (this.decisions.length > this.maxHistory) {
      this.decisions.length = this.maxHistory;
    }
  }

  recentDecisions(n = 10): CouncilDecision[] {
    return this.decisions.slice(0, n);
  }

  // ── On-chain data ──

  setDogStats(stats: DogStats): void {
    this.dogStats = stats;
  }

  getDogStats(): DogStats | null {
    return this.dogStats;
  }

  addWhaleAlert(alert: WhaleAlert): void {
    this.whaleAlerts.unshift(alert);
    if (this.whaleAlerts.length > 50) this.whaleAlerts.length = 50;
  }

  setWhaleAlerts(alerts: WhaleAlert[]): void {
    this.whaleAlerts = alerts.slice(0, 50);
  }

  getWhaleAlerts(n = 10): WhaleAlert[] {
    return this.whaleAlerts.slice(0, n);
  }

  setConcentration(c: HolderConcentration): void {
    this.concentration = c;
  }

  setUTXODistribution(u: UTXODistribution): void {
    this.utxoDistribution = u;
  }

  setPrices(p: DogPrice[]): void {
    this.prices = p;
  }

  setForensic(f: ForensicSummary): void {
    this.forensic = f;
  }

  setRecentTransactions(txs: DogTransaction[]): void {
    this.recentTransactions = txs.slice(0, 20);
  }

  // ── Exposure calculations ──

  exposurePct(symbol: string): number {
    if (!this.paper || this.paper.totalEquity === 0) return 0;
    const pos = this.paper.positions[symbol];
    if (!pos) return 0;
    return (Math.abs(pos.qty) * pos.mark_price) / this.paper.totalEquity;
  }

  totalCryptoExposurePct(cryptoSymbols: string[]): number {
    if (!this.paper || this.paper.totalEquity === 0) return 0;
    let total = 0;
    for (const symbol of cryptoSymbols) {
      const pos = this.paper.positions[symbol];
      if (pos) total += Math.abs(pos.qty) * pos.mark_price;
    }
    return total / this.paper.totalEquity;
  }

  // ── Serialization for agents ──

  getOnChainState(): OnChainState {
    return {
      stats: this.dogStats,
      whaleAlerts: this.whaleAlerts.slice(0, 10),
      concentration: this.concentration,
      utxoDistribution: this.utxoDistribution,
      prices: this.prices,
      forensic: this.forensic,
      recentTransactions: this.recentTransactions,
    };
  }

  serializeForAgent(): Record<string, unknown> {
    return {
      market: this.allSnapshots(),
      orderbooks: Array.from(this.orderbooks.values()).map((ob) => ({
        symbol: ob.symbol,
        topBids: ob.bids.slice(0, 5),
        topAsks: ob.asks.slice(0, 5),
      })),
      paper: this.paper,
      onchain: this.getOnChainState(),
      recent_decisions: this.recentDecisions(5).map((d) => ({
        cycle_id: d.cycle_id,
        timestamp: d.timestamp,
        final: d.final,
      })),
    };
  }
}
