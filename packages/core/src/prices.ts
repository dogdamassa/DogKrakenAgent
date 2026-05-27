// Official price sources for $DOG used by the arbitrage detector and live
// dashboard mark-to-market. We deliberately bypass aggregators here to quote
// the user the SAME number each venue would show on its own UI:
//
// - **Kraken CEX**: queried via the Kraken CLI directly (`kraken ticker
//   DOG/USD`). Reflects exactly what kraken.com would show.
// - **DotSwap on Nexus (Bitcoin L1)**: queried via api.dotswap.app, which is
//   the backend that also powers swap.dogofbitcoin.com. The pool quotes
//   DOG/BTC; we convert to USD using Kraken's own BTC/USD (XBT/USD) price for
//   consistency.
//
// All calls are best-effort — null on any failure so the caller can decide
// whether to fall back to a secondary source (dogdata.xyz aggregator) or skip
// the panel entirely.

import type { KrakenBridge } from './kraken.js';

const DOTSWAP_TICKERS_URL = 'https://api.dotswap.app/brc20swap/external/tickers';
const DOG_RUNE_BTC_POOL_ID = 'DOG•GO•TO•THE•MOON/BTC';

export type OfficialPriceSnapshot = {
  kraken_usd: number | null;        // direct from Kraken CLI ticker
  btc_usd: number | null;           // Kraken XBT/USD ticker (for L1→USD conversion)
  dotswap_btc: number | null;       // DotSwap ticker DOG/BTC last price
  dotswap_usd: number | null;       // dotswap_btc × btc_usd
  sources: {
    kraken: 'kraken-cli' | null;
    dotswap: 'dotswap-api' | null;
    btc: 'kraken-cli' | null;
  };
  fetched_at: string;
};

export async function getOfficialPrices(bridge: KrakenBridge): Promise<OfficialPriceSnapshot> {
  // Kraken's CLI accepts BTC/USD (not the legacy XBT/USD asset pair).
  const [krakenDogPx, btcUsdPx, dotswapDogBtc] = await Promise.allSettled([
    bridge.tickerLastPrice('DOG/USD'),
    bridge.tickerLastPrice('BTC/USD'),
    fetchDotswapDogBtcPrice(),
  ]);

  const kraken_usd = krakenDogPx.status === 'fulfilled' ? krakenDogPx.value : null;
  const btc_usd = btcUsdPx.status === 'fulfilled' ? btcUsdPx.value : null;
  const dotswap_btc = dotswapDogBtc.status === 'fulfilled' ? dotswapDogBtc.value : null;
  const dotswap_usd = (dotswap_btc !== null && btc_usd !== null && btc_usd > 0)
    ? dotswap_btc * btc_usd
    : null;

  return {
    kraken_usd,
    btc_usd,
    dotswap_btc,
    dotswap_usd,
    sources: {
      kraken: kraken_usd !== null ? 'kraken-cli' : null,
      dotswap: dotswap_btc !== null ? 'dotswap-api' : null,
      btc: btc_usd !== null ? 'kraken-cli' : null,
    },
    fetched_at: new Date().toISOString(),
  };
}

async function fetchDotswapDogBtcPrice(): Promise<number | null> {
  try {
    const res = await globalThis.fetch(DOTSWAP_TICKERS_URL, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const parsed: unknown = await res.json();
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : ((parsed as Record<string, unknown>)['data'] as unknown[] | undefined) ?? [];
    const entry = (list as Array<Record<string, unknown>>).find(
      (t) => t['ticker_id'] === DOG_RUNE_BTC_POOL_ID || t['pool_id'] === DOG_RUNE_BTC_POOL_ID,
    );
    if (!entry) return null;
    const price = Number(entry['last_price']);
    return Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}
