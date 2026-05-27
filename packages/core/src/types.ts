// ── Shared primitives ──
export type Side = 'long' | 'short';
export type OrderType = 'market' | 'limit';
export type KrakenMode = 'wsl' | 'native';

// ── Kraken CLI data ──
export type MarketSnapshot = {
  symbol: string;
  last: number;
  bid: number;
  ask: number;
  vol_24h: number;
  change_24h_pct: number;
  asOf: string;
};

export type OrderBookEntry = { price: number; volume: number };
export type OrderBook = {
  symbol: string;
  bids: OrderBookEntry[];
  asks: OrderBookEntry[];
  asOf: string;
};

export type OHLCCandle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type PaperStatus = {
  cash: number;
  positions: Record<string, { qty: number; avg_price: number; mark_price: number; pnl: number }>;
  totalEquity: number;
  asOf: string;
};

export type TradeOrder = {
  symbol: string;
  side: Side;
  size: number;
  type: OrderType;
  price?: number;
  stop_pct?: number;
  take_profit_pct?: number;
};

// ── dogdata.xyz types ──
export type DogStats = {
  totalHolders: number;
  totalUTXOs: number;
  totalSupply: number;
  circulatingSupply: number;
  burned: number;
  asOf: string;
};

export type WhaleAlert = {
  txid: string;
  amount: number;
  amountUSD: number;
  severity: 'HIGH' | 'MEDIUM' | 'ALERT';
  type: string;
  senderCount: number;
  receiverCount: number;
  blockHeight: number;
  timestamp: string;
};

export type HolderConcentration = {
  top10Pct: number;
  top25Pct: number;
  top50Pct: number;
  top100Pct: number;
  giniCoefficient: number;
  asOf: string;
};

export type UTXODistribution = {
  buckets: Record<string, number>;
  totalUTXOs: number;
  averageAge: number;
  medianAge: number;
  lthPct: number;
  sthPct: number;
  asOf: string;
};

export type DogPrice = {
  exchange: string;
  type: 'cex' | 'dex' | 'aggregator';
  chain: string;
  priceUSD: number;
  priceBTC: number;
  change24hPct: number;
  volume24hUSD: number;
  liquidityUSD: number;
  stale: boolean;
  fetchedAt: string;
};

export type ForensicSummary = {
  totalRecipients: number;
  stillHolding: number;
  soldEverything: number;
  accumulated: number;
  retentionRate: number;
  asOf: string;
};

export type DogTransaction = {
  txid: string;
  blockHeight: number;
  timestamp: string;
  type: string;
  amount: number;
  sender: string;
  receiver: string;
};

export type SSEEvent = {
  type: 'heartbeat' | 'new_transaction' | 'whale_alert' | 'price_update' | 'scanner_update';
  timestamp: string;
  data: unknown;
};

// ── Agent output types ──
export type OnChainSignal = {
  agent: 'onchain';
  sentiment: 'bullish' | 'bearish' | 'neutral';
  whaleActivity: string;
  holderTrend: string;
  conviction: number;
  reasoning: string;
};

export type MarketSignal = {
  agent: 'market';
  trend: 'bullish' | 'bearish' | 'neutral';
  side: Side;
  entryPrice: number;
  entryType: OrderType;
  sizeSuggestion: number;
  exitConditions: { stop_pct: number; take_profit_pct: number };
  reasoning: string;
};

export type RiskVerdict = {
  agent: 'risk';
  verdict: 'approve' | 'limit' | 'veto';
  max_size: number;
  mandatory_stop_pct: number;
  reasoning: string;
};

export type CouncilRound = OnChainSignal | MarketSignal | RiskVerdict;
export type AgentName = 'onchain' | 'market' | 'risk';

export type CouncilDecision = {
  cycle_id: string;
  timestamp: string;
  rounds: CouncilRound[];
  final: { action: 'execute' | 'skip'; trade?: TradeOrder; reason?: string };
};

// ── Audit ──
export type AuditEvent =
  | { ts: string; type: 'council.start'; cycle_id: string }
  | { ts: string; type: 'agent.thought'; agent: AgentName; content: string; tokens?: number }
  | { ts: string; type: 'agent.output'; agent: AgentName; payload: CouncilRound }
  | { ts: string; type: 'council.decision'; decision: CouncilDecision }
  | { ts: string; type: 'whale.alert'; alert: WhaleAlert }
  | { ts: string; type: 'dogdata.snapshot'; stats: DogStats }
  | { ts: string; type: 'kraken.call'; cmd: string; stdout: string; exit: number; stderr?: string }
  | { ts: string; type: 'kraken.error'; cmd: string; error: string };

// ── On-chain state for council ──
export type OnChainState = {
  stats: DogStats | null;
  whaleAlerts: WhaleAlert[];
  concentration: HolderConcentration | null;
  utxoDistribution: UTXODistribution | null;
  prices: DogPrice[];
  forensic: ForensicSummary | null;
  recentTransactions: DogTransaction[];
};
