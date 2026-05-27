import type {
  DogStats,
  WhaleAlert,
  DogPrice,
  HolderConcentration,
  UTXODistribution,
  ForensicSummary,
  DogTransaction,
  SSEEvent,
} from './types.js';

export type DogDataClientOpts = {
  baseUrl?: string;
  apiKey?: string;
};

export class DogDataClient {
  private baseUrl: string;
  private headers: Record<string, string>;

  constructor(opts: DogDataClientOpts = {}) {
    this.baseUrl = (opts.baseUrl ?? process.env.DOGDATA_BASE_URL ?? 'https://www.dogdata.xyz/api').replace(/\/$/, '');
    const key = opts.apiKey ?? process.env.DOGDATA_API_KEY;
    this.headers = {
      'Accept': 'application/json',
      ...(key ? { 'Authorization': `Bearer ${key}` } : {}),
    };
  }

  private async fetch<T>(path: string, params?: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }
    }
    const res = await globalThis.fetch(url.toString(), { headers: this.headers });
    if (!res.ok) {
      throw new Error(`dogdata.xyz ${path} returned ${res.status}: ${await res.text().catch(() => '')}`);
    }
    return res.json() as Promise<T>;
  }

  async getStats(): Promise<DogStats> {
    const raw = await this.fetch<Record<string, unknown>>('/dog-rune/stats');
    const data = (raw['data'] ?? raw) as Record<string, unknown>;
    return {
      totalHolders: Number(data['total_holders'] ?? data['totalHolders'] ?? 0),
      totalUTXOs: Number(data['total_utxos'] ?? data['totalUTXOs'] ?? 0),
      totalSupply: Number(data['total_supply'] ?? data['totalSupply'] ?? 0),
      circulatingSupply: Number(data['circulating_supply'] ?? data['circulatingSupply'] ?? 0),
      burned: Number(data['burned'] ?? 0),
      asOf: new Date().toISOString(),
    };
  }

  async getWhaleAlerts(threshold = 1_000_000): Promise<WhaleAlert[]> {
    const raw = await this.fetch<Record<string, unknown>>('/whale-alerts', {
      threshold: String(threshold),
    });
    const items = (raw['data'] ?? raw) as Record<string, unknown>[];
    if (!Array.isArray(items)) return [];
    return items.map(normalizeWhaleAlert);
  }

  async getPrices(): Promise<DogPrice[]> {
    const raw = await this.fetch<Record<string, unknown>>('/markets');
    const items = (raw['data'] ?? raw) as Record<string, unknown>[];
    if (!Array.isArray(items)) return [];
    return items.map(normalizePrice);
  }

  async getKrakenPrice(): Promise<DogPrice | null> {
    try {
      const raw = await this.fetch<Record<string, unknown>>('/price/kraken');
      const data = (raw['data'] ?? raw) as Record<string, unknown>;
      return normalizePrice(data);
    } catch {
      return null;
    }
  }

  // Sum of 24h trading volume across every exchange dogdata tracks (Gate, MEXC,
  // BingX, Kraken, Coinbase, Bitget, DotSwap, etc — 17+ DOG markets).
  // Source: /api/markets returns an array of tickers with `volumeUsd` per pair.
  // Returns 0 on any failure (caller can treat null vs 0 the same way).
  async getDogTotalVolume24hUsd(): Promise<number> {
    try {
      const raw = await this.fetch<Record<string, unknown>>('/markets');
      const inner = (raw['tickers'] ?? raw['data'] ?? raw) as unknown;
      const list = Array.isArray(inner) ? inner : [];
      let total = 0;
      for (const t of list) {
        const v = Number((t as Record<string, unknown>)['volumeUsd'] ?? (t as Record<string, unknown>)['volume_24h_usd'] ?? 0);
        if (Number.isFinite(v)) total += v;
      }
      return Math.round(total);
    } catch {
      return 0;
    }
  }

  // Dogswap is the Bitcoin L1 DEX behind swap.dogofbitcoin.com.
  // Used for inventory-based arbitrage against the Kraken CEX price.
  async getDogswapPrice(): Promise<DogPrice | null> {
    try {
      const raw = await this.fetch<Record<string, unknown>>('/price/dogswap');
      const data = (raw['data'] ?? raw) as Record<string, unknown>;
      return normalizePrice(data);
    } catch {
      return null;
    }
  }

  async getConcentration(): Promise<HolderConcentration> {
    const raw = await this.fetch<Record<string, unknown>>('/metrics/holder-concentration');
    const data = (raw['data'] ?? raw) as Record<string, unknown>;
    return {
      top10Pct: Number(data['top_10_pct'] ?? data['top10Pct'] ?? 0),
      top25Pct: Number(data['top_25_pct'] ?? data['top25Pct'] ?? 0),
      top50Pct: Number(data['top_50_pct'] ?? data['top50Pct'] ?? 0),
      top100Pct: Number(data['top_100_pct'] ?? data['top100Pct'] ?? 0),
      giniCoefficient: Number(data['gini_coefficient'] ?? data['giniCoefficient'] ?? 0),
      asOf: new Date().toISOString(),
    };
  }

  async getUTXODistribution(): Promise<UTXODistribution> {
    const raw = await this.fetch<Record<string, unknown>>('/metrics/utxo');
    const data = (raw['data'] ?? raw) as Record<string, unknown>;
    return {
      buckets: (data['buckets'] ?? {}) as Record<string, number>,
      totalUTXOs: Number(data['total_utxos'] ?? data['totalUTXOs'] ?? 0),
      averageAge: Number(data['average_age'] ?? data['averageAge'] ?? 0),
      medianAge: Number(data['median_age'] ?? data['medianAge'] ?? 0),
      lthPct: Number(data['lth_pct'] ?? data['lthPct'] ?? 0),
      sthPct: Number(data['sth_pct'] ?? data['sthPct'] ?? 0),
      asOf: new Date().toISOString(),
    };
  }

  async getForensicSummary(): Promise<ForensicSummary> {
    const raw = await this.fetch<Record<string, unknown>>('/forensic/summary');
    const data = (raw['data'] ?? raw) as Record<string, unknown>;
    return {
      totalRecipients: Number(data['total_recipients'] ?? data['totalRecipients'] ?? 0),
      stillHolding: Number(data['still_holding'] ?? data['stillHolding'] ?? 0),
      soldEverything: Number(data['sold_everything'] ?? data['soldEverything'] ?? 0),
      accumulated: Number(data['accumulated'] ?? 0),
      retentionRate: Number(data['retention_rate'] ?? data['retentionRate'] ?? 0),
      asOf: new Date().toISOString(),
    };
  }

  async getRecentTransactions(): Promise<DogTransaction[]> {
    const raw = await this.fetch<Record<string, unknown>>('/dog-rune/transactions-kv');
    const items = (raw['data'] ?? raw) as Record<string, unknown>[];
    if (!Array.isArray(items)) return [];
    return items.slice(0, 20).map(normalizeTransaction);
  }

  async getAirdropSummary(): Promise<Record<string, unknown>> {
    return this.fetch('/airdrop/summary');
  }

  async health(): Promise<{ ok: boolean; status: string }> {
    try {
      const raw = await this.fetch<Record<string, unknown>>('/health');
      return { ok: true, status: String(raw['status'] ?? 'ok') };
    } catch (e) {
      return { ok: false, status: (e as Error).message };
    }
  }

  streamEvents(
    eventTypes: SSEEvent['type'][] = ['whale_alert', 'price_update', 'new_transaction'],
    onEvent: (event: SSEEvent) => void,
    onError?: (error: Error) => void,
  ): AbortController {
    const controller = new AbortController();
    const url = `${this.baseUrl}/events?events=${eventTypes.join(',')}`;

    const connect = () => {
      globalThis.fetch(url, { headers: this.headers, signal: controller.signal })
        .then(async (res) => {
          if (!res.ok || !res.body) {
            onError?.(new Error(`SSE connect failed: ${res.status}`));
            return;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            let currentEventType = '';
            for (const line of lines) {
              if (line.startsWith('event: ')) {
                currentEventType = line.slice(7).trim();
              } else if (line.startsWith('data: ') && currentEventType) {
                try {
                  const data = JSON.parse(line.slice(6));
                  onEvent({
                    type: currentEventType as SSEEvent['type'],
                    timestamp: String(data['timestamp'] ?? new Date().toISOString()),
                    data,
                  });
                } catch { /* skip malformed */ }
                currentEventType = '';
              }
            }
          }

          // Reconnect on stream end (unless aborted)
          if (!controller.signal.aborted) {
            setTimeout(connect, 3000);
          }
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            onError?.(err as Error);
            setTimeout(connect, 5000);
          }
        });
    };

    connect();
    return controller;
  }
}

// ── Normalizers ──

function normalizeWhaleAlert(raw: Record<string, unknown>): WhaleAlert {
  return {
    txid: String(raw['txid'] ?? ''),
    amount: Number(raw['amount'] ?? 0),
    amountUSD: Number(raw['amount_usd'] ?? raw['amountUSD'] ?? 0),
    severity: (String(raw['severity'] ?? 'MEDIUM')) as WhaleAlert['severity'],
    type: String(raw['type'] ?? raw['classification'] ?? 'unknown'),
    senderCount: Number(raw['sender_count'] ?? raw['senderCount'] ?? 0),
    receiverCount: Number(raw['receiver_count'] ?? raw['receiverCount'] ?? 0),
    blockHeight: Number(raw['block_height'] ?? raw['blockHeight'] ?? 0),
    timestamp: String(raw['timestamp'] ?? new Date().toISOString()),
  };
}

function normalizePrice(raw: Record<string, unknown>): DogPrice {
  return {
    exchange: String(raw['exchange'] ?? 'unknown'),
    type: String(raw['type'] ?? 'cex') as DogPrice['type'],
    chain: String(raw['chain'] ?? 'bitcoin-l1'),
    priceUSD: Number(raw['price_usd'] ?? raw['priceUSD'] ?? 0),
    priceBTC: Number(raw['price_btc'] ?? raw['priceBTC'] ?? 0),
    change24hPct: Number(raw['change_24h_pct'] ?? raw['change24hPct'] ?? 0),
    volume24hUSD: Number(raw['volume_24h_usd'] ?? raw['volume24hUSD'] ?? 0),
    liquidityUSD: Number(raw['liquidity_usd'] ?? raw['liquidityUSD'] ?? 0),
    stale: Boolean(raw['stale'] ?? false),
    fetchedAt: String(raw['fetched_at'] ?? raw['fetchedAt'] ?? new Date().toISOString()),
  };
}

function normalizeTransaction(raw: Record<string, unknown>): DogTransaction {
  return {
    txid: String(raw['txid'] ?? ''),
    blockHeight: Number(raw['block_height'] ?? raw['blockHeight'] ?? 0),
    timestamp: String(raw['timestamp'] ?? ''),
    type: String(raw['type'] ?? 'transfer'),
    amount: Number(raw['amount'] ?? 0),
    sender: String(raw['sender'] ?? raw['from'] ?? ''),
    receiver: String(raw['receiver'] ?? raw['to'] ?? ''),
  };
}
