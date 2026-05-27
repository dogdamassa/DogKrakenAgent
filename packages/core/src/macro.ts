// Lightweight macro-data fetcher. Uses CoinGecko's free public API (no key,
// rate-limited but fine for council cadence). Returns nulls on any failure so
// the council never crashes — the mock/LLM just gets fewer signals.

export type MacroSnapshot = {
  btc_dominance_pct: number | null;
  btc_24h_pct: number | null;
  btc_usd: number | null;                // bonus: BTC price for market context panel
  dog_usd: number | null;                // DOG price per CoinGecko (cross-check vs Kraken)
  dog_24h_pct: number | null;            // DOG 24h price change
  dog_volume_24h_usd: number | null;     // DOG 24h trading volume (aggregate across exchanges)
  dxy: number | null;                    // reserved for future Federal Reserve data
  fetched_at: string;
};

const GLOBAL_URL = 'https://api.coingecko.com/api/v3/global';
// CoinGecko: cheap call for BTC + DOG, but the free tier rate-limits at ~10-30
// req/min. Server caches the result for 5 min to stay polite.
const PRICE_URL = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,dog-go-to-the-moon-rune&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true';

export async function fetchMacro(): Promise<MacroSnapshot> {
  const out: MacroSnapshot = {
    btc_dominance_pct: null,
    btc_24h_pct: null,
    btc_usd: null,
    dog_usd: null,
    dog_24h_pct: null,
    dog_volume_24h_usd: null,
    dxy: null,
    fetched_at: new Date().toISOString(),
  };
  await Promise.allSettled([
    (async () => {
      try {
        const r = await globalThis.fetch(GLOBAL_URL, { headers: { Accept: 'application/json' } });
        if (!r.ok) return;
        const j = await r.json() as { data?: { market_cap_percentage?: Record<string, number> } };
        const dom = j.data?.market_cap_percentage?.['btc'];
        if (typeof dom === 'number') out.btc_dominance_pct = round2(dom);
      } catch { /* swallow */ }
    })(),
    (async () => {
      try {
        const r = await globalThis.fetch(PRICE_URL, { headers: { Accept: 'application/json' } });
        if (!r.ok) return;
        const j = await r.json() as {
          bitcoin?: { usd?: number; usd_24h_change?: number };
          'dog-go-to-the-moon-rune'?: { usd?: number; usd_24h_change?: number; usd_24h_vol?: number };
        };
        if (typeof j.bitcoin?.usd === 'number') out.btc_usd = round2(j.bitcoin.usd);
        if (typeof j.bitcoin?.usd_24h_change === 'number') out.btc_24h_pct = round2(j.bitcoin.usd_24h_change);
        const dog = j['dog-go-to-the-moon-rune'];
        if (typeof dog?.usd === 'number') out.dog_usd = dog.usd;
        if (typeof dog?.usd_24h_change === 'number') out.dog_24h_pct = round2(dog.usd_24h_change);
        if (typeof dog?.usd_24h_vol === 'number') out.dog_volume_24h_usd = Math.round(dog.usd_24h_vol);
      } catch { /* swallow */ }
    })(),
  ]);
  return out;
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
