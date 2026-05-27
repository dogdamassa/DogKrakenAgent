import express, { type Request, type Response } from 'express';
import { watch } from 'node:fs';
import { existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import {
  loadConfig,
  saveConfig,
  buildConfig,
  STRATEGIES,
  listStrategies,
  readLedger,
  readCouncils,
  latestCouncil,
  appendLedger,
  appendCouncil,
  appendMany,
  snapshot,
  splitDCA,
  minViableLumpSum,
  minViableWeeklyDCA,
  minViableMonthlyDCA,
  runBacktest,
  type BacktestPlan,
  detectArb,
  appendArb,
  readArbs,
  arbPnlSummary,
  type ArbCycle,
  getOfficialPrices,
  fetchMacro,
  readPrograms,
  writePrograms,
  createProgram,
  shouldFire,
  applyFire,
  expireOldPrograms,
  type DcaProgram,
  KrakenBridge,
  KrakenExecutor,
  DogDataClient,
  type LedgerEntry,
  type SleeveName,
  type StoredCouncil,
  type PortfolioSnapshot,
  type AllocationMode,
  type StrategyId,
  type DayOfWeek,
} from '@marketmind/core';
import { runDogCouncil } from '@marketmind/agents';

const SYMBOL = 'DOG/USD';
const AGENT_SYSTEM = `You are the MarketMind Agent — the user's interface to the 4-agent council (3 specialists: Macro, On-chain, Orderbook + 1 Risk officer) deliberating on their $DOG plan.

Your job: answer the user's questions about the latest pending council decision and the current state of their HODL/REALIZE/TRADE sleeves. Be concise (2-4 sentences max), specific with numbers, and never invent data not present in the context.

Hard rules:
- HODL sleeve is locked for 5 years. NEVER suggest selling HODL.
- If asked to take an action, remind the user they must click [accept] to execute (or run \`marketmind council --accept\`).
- Use the strategy preset's realize_trigger_pct when explaining when REALIZE will fire.
- If the council is in mock mode (no Anthropic key), say so once.

Style: like a senior trader explaining to a friend. No fluff. No emoji. No markdown headers.`;

export type ServerOpts = {
  port: number;
  cwd?: string;
  dashboardDist?: string; // path to packages/dashboard/dist
};

export async function startServer(opts: ServerOpts): Promise<{ close: () => void; url: string }> {
  const app = express();
  app.use(express.json({ limit: '256kb' }));
  app.use((_, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    next();
  });
  app.options('*', (_, res) => { res.status(204).end(); });

  const cwd = opts.cwd ?? process.cwd();
  const dogdata = new DogDataClient();
  const bridge = new KrakenBridge();
  const executor = new KrakenExecutor(bridge);

  // ── State helpers ──────────────────────────────────────────────────────

  async function getPrice(): Promise<number | null> {
    // Primary: Kraken CLI direct (same source the market bar shows) — keeps
    // every panel (mark-to-market, arb, DCA program ref) on a consistent number.
    try {
      const direct = await bridge.tickerLastPrice('DOG/USD');
      if (direct && direct > 0) return direct;
    } catch { /* fall through */ }
    try {
      const k = await dogdata.getKrakenPrice();
      if (k && k.priceUSD > 0) return k.priceUSD;
    } catch { /* fall through */ }
    try {
      const prices = await dogdata.getPrices();
      const first = prices.find((p) => p.priceUSD > 0);
      if (first) return first.priceUSD;
    } catch { /* fall through */ }
    return null;
  }

  // Market context — primary data bar above all other zones. Bundles BTC + DOG
  // price (Kraken CLI), 24h volume + holders (dogdata), and a WALL ALERT that
  // ONLY fires when a single side of the orderbook stacks more than the
  // configured DOG threshold (default 20M, e.g. ~$14k notional).
  const WALL_ALERT_DOG_THRESHOLD = 20_000_000; // 20M DOG

  // CoinGecko free tier rate-limits at ~10 req/min. Cache the macro snapshot
  // for 5 min so dashboard polling doesn't blow the budget.
  let macroCache: { ts: number; data: Awaited<ReturnType<typeof fetchMacro>> } | null = null;
  async function getMacroCached(): Promise<Awaited<ReturnType<typeof fetchMacro>>> {
    const now = Date.now();
    if (macroCache && now - macroCache.ts < 5 * 60 * 1000) return macroCache.data;
    const data = await fetchMacro();
    macroCache = { ts: now, data };
    return data;
  }

  async function buildMarketContext(): Promise<{
    btc_usd: number | null;
    btc_24h_pct: number | null;
    btc_dominance_pct: number | null;
    dog_kraken_usd: number | null;
    dog_24h_pct: number | null;
    dog_volume_24h_usd: number;
    dog_total_holders: number | null;
    wall_alert: { side: 'buy' | 'sell'; dog_qty: number; usd: number; price: number } | null;
  }> {
    const [official, macroSnap, stats, dogKrakenAggr] = await Promise.all([
      getOfficialPrices(bridge),
      getMacroCached(),
      dogdata.getStats().catch(() => null),
      dogdata.getKrakenPrice().catch(() => null),
    ]);
    const dog_volume_24h_usd = await dogdata.getDogTotalVolume24hUsd().catch(() => 0);
    // 24h % fallback: if CoinGecko rate-limited, use dogdata's pre-computed
    // change24hPct (sourced from each exchange directly) for DOG.
    const dog_24h_pct = macroSnap.dog_24h_pct ?? dogKrakenAggr?.change24hPct ?? null;

    // Wall alert: scan top 20 levels each side, flag only when a SINGLE level
    // holds >= WALL_ALERT_DOG_THRESHOLD DOG.
    let wall_alert: { side: 'buy' | 'sell'; dog_qty: number; usd: number; price: number } | null = null;
    try {
      const ob = await bridge.orderbook(SYMBOL, 20);
      const bigBid = ob.bids.find((b) => b.volume >= WALL_ALERT_DOG_THRESHOLD);
      const bigAsk = ob.asks.find((a) => a.volume >= WALL_ALERT_DOG_THRESHOLD);
      // Pick whichever is bigger if both exist.
      const pick = bigBid && bigAsk
        ? (bigBid.volume > bigAsk.volume ? { side: 'buy' as const, lvl: bigBid } : { side: 'sell' as const, lvl: bigAsk })
        : bigBid ? { side: 'buy' as const, lvl: bigBid }
        : bigAsk ? { side: 'sell' as const, lvl: bigAsk }
        : null;
      if (pick) {
        wall_alert = {
          side: pick.side,
          dog_qty: Math.round(pick.lvl.volume),
          usd: Math.round(pick.lvl.price * pick.lvl.volume * 100) / 100,
          price: pick.lvl.price,
        };
      }
    } catch { /* ignore */ }

    return {
      btc_usd: official.btc_usd,
      btc_24h_pct: macroSnap.btc_24h_pct,
      btc_dominance_pct: macroSnap.btc_dominance_pct,
      dog_kraken_usd: official.kraken_usd,
      dog_24h_pct,
      dog_volume_24h_usd,
      dog_total_holders: stats?.totalHolders ?? null,
      wall_alert,
    };
  }

  async function buildStatus(): Promise<{
    ok: boolean;
    config: unknown;
    strategy: unknown;
    snapshot: PortfolioSnapshot | null;
    latest_council: StoredCouncil | null;
    today: { price: number | null; price_24h_pct: number | null; biggest_buy_wall_usd: number | null; biggest_sell_wall_usd: number | null; whales_24h: number };
    market: Awaited<ReturnType<typeof buildMarketContext>> | null;
    next_buy: { label: string; days_to_go: number; day: string } | null;
  }> {
    const config = await loadConfig(cwd);
    if (!config) {
      const market = await buildMarketContext().catch(() => null);
      return { ok: false, config: null, strategy: null, snapshot: null, latest_council: null, today: { price: null, price_24h_pct: null, biggest_buy_wall_usd: null, biggest_sell_wall_usd: null, whales_24h: 0 }, market, next_buy: null };
    }
    const preset = STRATEGIES[config.strategy];
    const [price, entries, latest, market] = await Promise.all([
      getPrice(),
      readLedger(cwd),
      latestCouncil(cwd),
      buildMarketContext(),
    ]);
    const snap = price ? snapshot(entries, price, new Date().toISOString()) : null;

    // 24h % is best surfaced from CoinGecko (already in market), fall back to dogdata
    let price24hPct: number | null = market.dog_24h_pct;
    if (price24hPct === null) {
      try {
        const k = await dogdata.getKrakenPrice();
        if (k) price24hPct = k.change24hPct;
      } catch { /* ignore */ }
    }

    let whales24h = 0;
    try {
      const alerts = await dogdata.getWhaleAlerts(5_000_000);
      whales24h = alerts.length;
    } catch { /* ignore */ }

    return {
      ok: true,
      config,
      strategy: preset,
      snapshot: snap,
      latest_council: latest,
      today: {
        price,
        price_24h_pct: price24hPct,
        // Walls are now ONLY surfaced as a top-level alert (market.wall_alert)
        // when a single level >= 20M DOG. Keep these as null in the legacy
        // shape so old clients don't show noise.
        biggest_buy_wall_usd: null,
        biggest_sell_wall_usd: null,
        whales_24h: whales24h,
      },
      market,
      next_buy: nextBuyHint(config),
    };
  }

  // Live orderbook (top N each side) — refreshed on each request, caller polls.
  app.get('/api/orderbook', async (req: Request, res: Response) => {
    try {
      const depth = Math.max(1, Math.min(20, Number(req.query['depth']) || 8));
      const ob = await bridge.orderbook(SYMBOL, depth);
      res.json({
        ok: true,
        ts: new Date().toISOString(),
        symbol: SYMBOL,
        bids: ob.bids.slice(0, depth).map((b) => ({ price: b.price, volume: b.volume, usd: Math.round(b.price * b.volume * 100) / 100 })),
        asks: ob.asks.slice(0, depth).map((a) => ({ price: a.price, volume: a.volume, usd: Math.round(a.price * a.volume * 100) / 100 })),
      });
    } catch (err) { res.status(502).json({ ok: false, error: (err as Error).message }); }
  });

  // Live on-chain transactions from dogdata.xyz. Cached briefly to be a polite citizen.
  let txCache: { ts: number; data: unknown[] } | null = null;
  app.get('/api/dogdata-tx', async (_req: Request, res: Response) => {
    try {
      const now = Date.now();
      if (txCache && now - txCache.ts < 10_000) {
        return res.json({ ok: true, cached: true, txs: txCache.data });
      }
      const [txs, whales] = await Promise.all([
        dogdata.getRecentTransactions().catch(() => []),
        dogdata.getWhaleAlerts(1_000_000).catch(() => []),
      ]);
      // Merge whales (richer) on top of plain transactions; dedupe by txid; newest first.
      const merged = new Map<string, Record<string, unknown>>();
      for (const w of whales) merged.set(w.txid, { txid: w.txid, ts: w.timestamp, amount: w.amount, amount_usd: w.amountUSD, type: 'whale_' + w.severity.toLowerCase(), severity: w.severity });
      for (const t of txs) if (t.txid && !merged.has(t.txid)) merged.set(t.txid, { txid: t.txid, ts: t.timestamp, amount: t.amount, type: t.type });
      const out = Array.from(merged.values()).sort((a, b) => String(b['ts']).localeCompare(String(a['ts']))).slice(0, 12);
      txCache = { ts: now, data: out };
      return res.json({ ok: true, cached: false, txs: out });
    } catch (err) { return res.status(500).json({ ok: false, error: (err as Error).message }); }
  });

  // ── REST API ───────────────────────────────────────────────────────────

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, ts: new Date().toISOString() });
  });

  app.get('/api/status', async (_req: Request, res: Response) => {
    try { res.json(await buildStatus()); }
    catch (err) { res.status(500).json({ error: (err as Error).message }); }
  });

  // ── Proactive advisory scheduler ─────────────────────────────────────
  // Runs the council 3× per day (every 8h) with status='advisory'. These
  // councils don't auto-execute — they sit as briefings the user can read
  // and optionally promote to a pending execution via the dashboard.
  async function runAdvisory(): Promise<void> {
    try {
      const config = await loadConfig(cwd);
      if (!config) return; // no plan yet, nothing to advise on
      const preset = STRATEGIES[config.strategy];
      const price = await getPrice();
      if (!price) return;
      const entries = await readLedger(cwd);
      const snap = snapshot(entries, price, new Date().toISOString());
      const apiKey = process.env['ANTHROPIC_API_KEY'];
      const anthropic = apiKey && apiKey !== 'sk-ant-...' ? new Anthropic({ apiKey }) : undefined;
      const decision = await runDogCouncil({ strategy: preset, entries, snapshot: snap, dogdata, kraken: bridge, anthropic });
      await appendCouncil({
        council_id: decision.council_id,
        ts: decision.ts,
        status: 'advisory' as never,        // advisory tag (separate from pending)
        payload: { ...decision, status: 'advisory', kind: 'scheduled_briefing' },
      }, cwd);
      sse.broadcast({ kind: 'advisory', council_id: decision.council_id });
    } catch { /* swallow — best effort */ }
  }
  // Schedule 3×/day = every 8h. Also fire once 60s after boot so the dashboard
  // has at least one briefing on first load.
  setTimeout(runAdvisory, 60_000);
  setInterval(runAdvisory, 8 * 60 * 60 * 1000);
  app.post('/api/advise', async (_req: Request, res: Response) => {
    await runAdvisory();
    res.json({ ok: true });
  });

  // Cache OHLC history briefly — Kraken rate-limits and the data only refreshes daily.
  let ohlcCache: { ts: number; candles: import('@marketmind/core').OHLCCandle[] } | null = null;
  async function getDailyCandles(): Promise<import('@marketmind/core').OHLCCandle[]> {
    const now = Date.now();
    if (ohlcCache && now - ohlcCache.ts < 60 * 60 * 1000) return ohlcCache.candles;
    const candles = await bridge.ohlc(SYMBOL, 1440);
    ohlcCache = { ts: now, candles };
    return candles;
  }

  app.get('/api/backtest', async (_req: Request, res: Response) => {
    try {
      const candles = await getDailyCandles();
      if (!candles.length) return res.status(502).json({ error: 'no historical data from kraken' });

      // Resolve a plan to compare: use the user's actual config when present;
      // otherwise default to "$100/month on day 1" as the canonical baseline.
      const config = await loadConfig(cwd);
      let plan: BacktestPlan;
      if (config?.mode === 'dca' && config.dca?.amount_usd && config.dca?.buys_per_week && config.dca?.days_of_week) {
        plan = { mode: 'dca', amount_usd: config.dca.amount_usd, buys_per_week: config.dca.buys_per_week, days_of_week: config.dca.days_of_week };
      } else if (config?.mode === 'dca_monthly' && config.dca?.amount_usd) {
        plan = { mode: 'dca_monthly', amount_usd: config.dca.amount_usd, day_of_month: config.dca.day_of_month ?? 1 };
      } else if (config?.mode === 'lump') {
        plan = { mode: 'lump', amount_usd: config.total_deposit_usd };
      } else {
        plan = { mode: 'dca_monthly', amount_usd: 100, day_of_month: 1 };
      }

      // Standard rolling windows.
      const basePeriods: Record<string, number> = { '7D': 7, '30D': 30, '90D': 90, 'ALL': candles.length };

      // Find the BEST_PUMP window: a 90-day slice where the peak from start to
      // end is the largest in the history. This is where realize/hedge triggers
      // have the best chance of actually firing — the column that tells the
      // story when calm periods look identical for all strategies.
      const windowSize = Math.min(90, candles.length);
      let bestStart = -1;
      let bestPumpPct = 0;
      for (let i = 0; i + windowSize <= candles.length; i++) {
        const slice = candles.slice(i, i + windowSize);
        const start = slice[0]?.close ?? 0;
        if (start <= 0) continue;
        let maxClose = 0;
        for (const c of slice) if (c.close > maxClose) maxClose = c.close;
        const pump = ((maxClose - start) / start) * 100;
        if (pump > bestPumpPct) {
          bestPumpPct = pump;
          bestStart = i;
        }
      }

      const periods: Record<string, number> = { ...basePeriods };
      const periodSlices: Record<string, import('@marketmind/core').OHLCCandle[]> = {};
      for (const [pname, days] of Object.entries(basePeriods)) {
        periodSlices[pname] = candles.slice(-days);
      }
      // Only surface BEST_PUMP if it's actually a meaningful pump (>= 20%, the
      // softest realize trigger) — otherwise it's just another flat slice.
      if (bestStart >= 0 && bestPumpPct >= 20) {
        periods['BEST_PUMP'] = windowSize;
        periodSlices['BEST_PUMP'] = candles.slice(bestStart, bestStart + windowSize);
      }

      const matrix: Record<string, Record<string, ReturnType<typeof runBacktest>>> = {};
      for (const [pname, slice] of Object.entries(periodSlices)) {
        const row: Record<string, ReturnType<typeof runBacktest>> = {};
        for (const strat of Object.values(STRATEGIES)) {
          row[strat.id] = runBacktest(strat, slice, plan);
        }
        matrix[pname] = row;
      }
      return res.json({
        ok: true,
        plan,
        periods,
        matrix,
        best_pump: bestStart >= 0 && bestPumpPct >= 20 ? {
          peak_pct: Math.round(bestPumpPct * 10) / 10,
          start_ts: candles[bestStart]?.time ?? null,
          end_ts: candles[bestStart + windowSize - 1]?.time ?? null,
        } : null,
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // ── Dip-buy DCA programs ─────────────────────────────────────────
  // User tops up funds and chooses DCA: budget split into 1/2/3 chunks that
  // fire when DOG drops >= 5% (24h cooldown, 30-day TTL).

  async function tryFireAllPrograms(): Promise<{ fired: number; expired: number }> {
    const programs = await readPrograms(cwd);
    let changed = expireOldPrograms(programs);
    let fired = 0;
    const config = await loadConfig(cwd);
    if (config) {
      const preset = STRATEGIES[config.strategy];
      const price = await getPrice();
      if (price) {
        for (const program of programs) {
          if (!shouldFire(program, price)) continue;
          // Execute the chunk as a split DCA buy across HODL/REALIZE/TRADE.
          const refId = 'dip-' + program.id.slice(0, 6) + '-' + randomUUID().slice(0, 4);
          const split = splitDCA(preset, program.per_buy_usd);
          const entries: LedgerEntry[] = [];
          for (const sleeve of ['hodl', 'realize', 'trade'] as SleeveName[]) {
            const usd = split[sleeve];
            if (usd <= 0) continue;
            const r = await executor.buy({ symbol: SYMBOL, usd_amount: usd, price_usd: price, sleeve, type: 'dca', ref: refId });
            entries.push(r.entry);
          }
          await appendMany(entries, cwd);
          applyFire(program, price, refId);
          changed = true;
          fired += 1;
        }
      }
    }
    if (changed) await writePrograms(programs, cwd);
    return { fired, expired: 0 };
  }

  // Try firing every 5 min in background, and on every /api/status call (cheap
  // — just reads price + programs file).
  setInterval(() => { tryFireAllPrograms().catch(() => {}); }, 5 * 60 * 1000);

  app.get('/api/programs', async (_req: Request, res: Response) => {
    try {
      const fire = await tryFireAllPrograms();
      const programs = await readPrograms(cwd);
      const active = programs.filter((p) => p.status === 'active');
      const recent = programs.slice(-20).reverse();
      res.json({ ok: true, active, recent, fired_now: fire.fired });
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/topup-program', async (req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      if (!config) return res.status(400).json({ error: 'no config — run init first' });
      const amount = Number(req.body?.amount_usd);
      const splits = Number(req.body?.splits);
      const drop = req.body?.drop_trigger_pct !== undefined ? Number(req.body.drop_trigger_pct) : 5;
      if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'amount_usd > 0 required' });
      if (![1, 2, 3].includes(splits)) return res.status(400).json({ error: 'splits must be 1, 2, or 3' });
      const price = await getPrice();
      if (!price) return res.status(502).json({ error: 'no DOG price' });
      const program = createProgram(
        { amount_usd: amount, splits: splits as 1 | 2 | 3, drop_trigger_pct: drop, initial_ref_price_usd: price },
        () => randomUUID().slice(0, 12),
      );
      const programs = await readPrograms(cwd);
      programs.push(program);
      await writePrograms(programs, cwd);
      sse.broadcast({ kind: 'program', id: program.id });
      return res.json({ ok: true, program });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  // Allow user to cancel an active program (frees the budget conceptually —
  // tracked in summary only).
  app.post('/api/program/:id/cancel', async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const programs = await readPrograms(cwd);
      const p = programs.find((x) => x.id === id);
      if (!p) return res.status(404).json({ error: 'program not found' });
      if (p.status !== 'active') return res.status(400).json({ error: 'program not active' });
      p.status = 'expired';
      await writePrograms(programs, cwd);
      sse.broadcast({ kind: 'program', id });
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  // ── Arbitrage (Kraken CEX vs Dogswap L1) ─────────────────────────
  app.get('/api/arb', async (_req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      // Pull OFFICIAL prices first (Kraken CLI direct + DotSwap API).
      // Fall back to dogdata.xyz aggregator if either is unavailable.
      const [official, kFallback, lFallback, entries, arbs] = await Promise.all([
        getOfficialPrices(bridge),
        dogdata.getKrakenPrice().catch(() => null),
        dogdata.getDogswapPrice().catch(() => null),
        readLedger(cwd),
        readArbs(cwd),
      ]);
      const krakenPrice = official.kraken_usd ?? kFallback?.priceUSD ?? null;
      const l1Price = official.dotswap_usd ?? lFallback?.priceUSD ?? null;
      if (!krakenPrice || !l1Price) return res.status(502).json({ error: 'missing price (kraken or dotswap)' });

      // Kraken DOG balance = total spot DOG across hodl/realize/trade (excludes hedge short)
      const krakenDog = entries.reduce((s, e) => {
        if (e.sleeve === 'hedge') return s;
        return s + (e.side === 'buy' ? e.dog_qty : -e.dog_qty);
      }, 0);
      const l1Dog = config?.l1_inventory_dog ?? 0;
      const threshold = config?.arb_threshold_pct ?? 1.5;
      const opp = detectArb({
        kraken_price: krakenPrice,
        l1_price: l1Price,
        kraken_dog_balance: Math.max(0, krakenDog),
        l1_dog_balance: l1Dog,
        threshold_pct: threshold,
      });
      const summary = await arbPnlSummary(cwd);
      return res.json({
        ok: true,
        kraken_price_usd: krakenPrice,
        l1_price_usd: l1Price,
        spread_pct: Math.round(((Math.max(krakenPrice, l1Price) - Math.min(krakenPrice, l1Price)) / Math.min(krakenPrice, l1Price)) * 10000) / 100,
        threshold_pct: threshold,
        kraken_dog_inventory: Math.round(Math.max(0, krakenDog) * 100) / 100,
        l1_dog_inventory: l1Dog,
        opportunity: opp,
        history: arbs.slice(-10).reverse(),
        summary,
        // Provenance: surface which source each price came from so the
        // dashboard can label "kraken-cli" vs "dogdata fallback".
        price_sources: {
          kraken: official.kraken_usd !== null ? 'kraken-cli' : (kFallback ? 'dogdata-fallback' : 'missing'),
          dotswap: official.dotswap_usd !== null ? 'dotswap-api' : (lFallback ? 'dogdata-fallback' : 'missing'),
          btc_usd: official.btc_usd,
        },
      });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/arb/accept', async (req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      const [official, kFallback, lFallback, entries] = await Promise.all([
        getOfficialPrices(bridge),
        dogdata.getKrakenPrice().catch(() => null),
        dogdata.getDogswapPrice().catch(() => null),
        readLedger(cwd),
      ]);
      const krakenPrice = official.kraken_usd ?? kFallback?.priceUSD ?? null;
      const l1Price = official.dotswap_usd ?? lFallback?.priceUSD ?? null;
      if (!krakenPrice || !l1Price) return res.status(502).json({ error: 'missing price' });
      const krakenDog = entries.reduce((s, e) => {
        if (e.sleeve === 'hedge') return s;
        return s + (e.side === 'buy' ? e.dog_qty : -e.dog_qty);
      }, 0);
      const l1Dog = config?.l1_inventory_dog ?? 0;
      const threshold = config?.arb_threshold_pct ?? 1.5;
      const opp = detectArb({
        kraken_price: krakenPrice,
        l1_price: l1Price,
        kraken_dog_balance: Math.max(0, krakenDog),
        l1_dog_balance: l1Dog,
        threshold_pct: threshold,
      });
      if (!opp) return res.status(400).json({ error: 'no qualifying arb opportunity right now' });
      const size = Math.min(Number(req.body?.size_dog ?? opp.max_size_dog), opp.max_size_dog);
      if (size <= 0) return res.status(400).json({ error: 'size_dog must be > 0' });
      const ref = 'arb-' + randomUUID().slice(0, 8);

      // Execute the KRAKEN leg for real (paper account). DotSwap L1 leg stays
      // simulated until a Bitcoin wallet integration ships — flagged in `source`.
      // If sell_venue is Kraken, we sell DOG there (and we'd buy on L1).
      // If sell_venue is DotSwap, we buy DOG on Kraken here (and we'd sell on L1).
      const isSellKraken = opp.sell_venue === 'kraken';
      let krakenSimulated = true;
      try {
        if (isSellKraken) {
          const r = await executor.sell({
            symbol: SYMBOL,
            dog_qty: size,
            price_usd: krakenPrice,
            sleeve: 'trade',
            type: 'trade',
            ref,
          });
          krakenSimulated = r.simulated;
          await appendLedger(r.entry, cwd);
        } else {
          const r = await executor.buy({
            symbol: SYMBOL,
            usd_amount: size * krakenPrice,
            price_usd: krakenPrice,
            sleeve: 'trade',
            type: 'trade',
            ref,
          });
          krakenSimulated = r.simulated;
          await appendLedger(r.entry, cwd);
        }
      } catch (err) {
        // Bubble executor failures up — but we still let the arb cycle record
        // get written so the user sees the failed attempt in history.
        return res.status(502).json({ error: 'kraken leg execution failed: ' + (err as Error).message });
      }

      const cycle: ArbCycle = {
        ts: new Date().toISOString(),
        opp,
        size_dog: size,
        realized_profit_usd: Math.round(((opp.spread_pct / 100) * size * opp.kraken_price_usd - opp.fee_estimate_usd * (size / opp.max_size_dog)) * 100) / 100,
        source: krakenSimulated ? 'simulated' : 'kraken-only',
        ref,
      };
      await appendArb(cycle, cwd);
      sse.broadcast({ kind: 'arb', size });
      return res.json({ ok: true, cycle });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.get('/api/strategies', (_req: Request, res: Response) => {
    const out = listStrategies().map((s) => ({
      ...s,
      min_lump_usd: minViableLumpSum(s),
      min_weekly_dca_1: minViableWeeklyDCA(s, 1),
      min_weekly_dca_2: minViableWeeklyDCA(s, 2),
      min_weekly_dca_3: minViableWeeklyDCA(s, 3),
      min_monthly_dca: minViableMonthlyDCA(s),
    }));
    res.json({ strategies: out });
  });

  app.post('/api/init', async (req: Request, res: Response) => {
    try {
      const b = req.body ?? {};
      const strategy = String(b.strategy ?? '') as StrategyId;
      if (!STRATEGIES[strategy]) return res.status(400).json({ error: 'strategy must be diamond_paws | top_dog | alpha_hunter' });
      const preset = STRATEGIES[strategy];
      const total_deposit_usd = Number(b.total_deposit_usd);
      if (!Number.isFinite(total_deposit_usd) || total_deposit_usd <= 0) return res.status(400).json({ error: 'total_deposit_usd required and > 0' });
      const mode = (String(b.mode ?? 'dca').toLowerCase()) as AllocationMode;
      if (mode !== 'lump' && mode !== 'dca' && mode !== 'dca_monthly') return res.status(400).json({ error: 'mode must be lump, dca, or dca_monthly' });

      // Optional arb fields (apply across all modes)
      const l1_inventory_dog = Number.isFinite(Number(b.l1_inventory_dog)) ? Math.max(0, Number(b.l1_inventory_dog)) : undefined;
      const arb_threshold_pct = Number.isFinite(Number(b.arb_threshold_pct)) ? Math.max(0.1, Number(b.arb_threshold_pct)) : undefined;

      if (mode === 'dca_monthly') {
        const amount_usd = Number(b.amount_usd);
        const day_of_month = Number(b.day_of_month ?? 1);
        if (!Number.isFinite(amount_usd) || amount_usd <= 0) return res.status(400).json({ error: 'amount_usd required for dca_monthly' });
        if (!Number.isFinite(day_of_month) || day_of_month < 1 || day_of_month > 28) return res.status(400).json({ error: 'day_of_month must be 1..28' });
        const minMonth = minViableMonthlyDCA(preset);
        if (amount_usd < minMonth) return res.status(400).json({ error: `monthly DCA must be >= $${minMonth} for ${preset.name}` });
        const config = buildConfig({ strategy, total_deposit_usd, mode: 'dca_monthly', amount_usd, day_of_month });
        if (l1_inventory_dog !== undefined) config.l1_inventory_dog = l1_inventory_dog;
        if (arb_threshold_pct !== undefined) config.arb_threshold_pct = arb_threshold_pct;
        await saveConfig(config, cwd);
        sse.broadcast({ kind: 'config' });
        return res.json({ ok: true, config });
      }

      if (mode === 'lump') {
        const lumpMin = minViableLumpSum(preset);
        if (total_deposit_usd < lumpMin) return res.status(400).json({ error: `lump deposit must be >= $${lumpMin} for ${preset.name}` });
        const config = buildConfig({ strategy, total_deposit_usd, mode: 'lump' });
        if (l1_inventory_dog !== undefined) config.l1_inventory_dog = l1_inventory_dog;
        if (arb_threshold_pct !== undefined) config.arb_threshold_pct = arb_threshold_pct;
        await saveConfig(config, cwd);
        return res.json({ ok: true, config });
      }

      const amount_usd = Number(b.amount_usd);
      const buys_per_week = Number(b.buys_per_week) as 1 | 2 | 3;
      const days_of_week = (Array.isArray(b.days_of_week) ? b.days_of_week : []).map((d: unknown) => String(d).toLowerCase() as DayOfWeek);
      if (!Number.isFinite(amount_usd) || amount_usd <= 0) return res.status(400).json({ error: 'amount_usd required for dca mode' });
      if (![1, 2, 3].includes(buys_per_week)) return res.status(400).json({ error: 'buys_per_week must be 1, 2, or 3' });
      if (days_of_week.length !== buys_per_week) return res.status(400).json({ error: `days_of_week must have exactly ${buys_per_week} day(s)` });
      if (new Set(days_of_week).size !== days_of_week.length) return res.status(400).json({ error: 'days_of_week must be unique' });
      const minWeekly = minViableWeeklyDCA(preset, buys_per_week);
      if (amount_usd * buys_per_week < minWeekly) return res.status(400).json({ error: `weekly DCA must be >= $${minWeekly} (you have $${(amount_usd * buys_per_week).toFixed(2)})` });
      const config = buildConfig({ strategy, total_deposit_usd, mode: 'dca', amount_usd, buys_per_week, days_of_week });
      if (l1_inventory_dog !== undefined) config.l1_inventory_dog = l1_inventory_dog;
      if (arb_threshold_pct !== undefined) config.arb_threshold_pct = arb_threshold_pct;
      await saveConfig(config, cwd);
      sse.broadcast({ kind: 'config' });
      return res.json({ ok: true, config });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/allocate', async (req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      if (!config) return res.status(400).json({ error: 'no config — call /api/init first' });
      const preset = STRATEGIES[config.strategy];
      const amount = Number(req.body?.amount ?? config.total_deposit_usd);
      if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'amount must be > 0' });
      const price = await getPrice();
      if (!price) return res.status(502).json({ error: 'could not fetch DOG price' });
      const split = splitDCA(preset, amount);
      const refId = 'lump-' + randomUUID().slice(0, 8);
      const entries: LedgerEntry[] = [];
      let anySimulated = false;
      for (const sleeve of ['hodl', 'realize', 'trade'] as SleeveName[]) {
        const usd = split[sleeve];
        if (usd <= 0) continue;
        const r = await executor.buy({ symbol: SYMBOL, usd_amount: usd, price_usd: price, sleeve, type: 'lump', ref: refId });
        entries.push(r.entry);
        if (r.simulated) anySimulated = true;
      }
      await appendMany(entries, cwd);
      sse.broadcast({ kind: 'ledger', ref: refId });
      return res.json({ ok: true, ref: refId, simulated: anySimulated, entries });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.get('/api/history', async (req: Request, res: Response) => {
    try {
      const limit = Math.max(1, Math.min(500, Number(req.query['limit']) || 50));
      const [entries, councils] = await Promise.all([readLedger(cwd), readCouncils(cwd)]);
      res.json({
        trades: entries.slice(-limit).reverse(),
        councils: councils.slice(-limit).reverse(),
      });
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/dca', async (req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      if (!config) return res.status(400).json({ error: 'no config — run `marketmind init`' });
      const preset = STRATEGIES[config.strategy];
      const amount = Number(req.body?.amount ?? config.dca?.amount_usd);
      if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'amount required (no DCA configured)' });
      const price = await getPrice();
      if (!price) return res.status(502).json({ error: 'could not fetch DOG price' });
      const split = splitDCA(preset, amount);
      const refId = 'dca-' + randomUUID().slice(0, 8);
      const entries: LedgerEntry[] = [];
      let anySimulated = false;
      for (const sleeve of ['hodl', 'realize', 'trade'] as SleeveName[]) {
        const usd = split[sleeve];
        if (usd <= 0) continue;
        const r = await executor.buy({ symbol: SYMBOL, usd_amount: usd, price_usd: price, sleeve, type: 'dca', ref: refId });
        entries.push(r.entry);
        if (r.simulated) anySimulated = true;
      }
      await appendMany(entries, cwd);
      sse.broadcast({ kind: 'ledger', ref: refId });
      return res.json({ ok: true, ref: refId, simulated: anySimulated, entries });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/council', async (_req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      if (!config) return res.status(400).json({ error: 'no config' });
      const preset = STRATEGIES[config.strategy];
      const price = await getPrice();
      if (!price) return res.status(502).json({ error: 'no price' });
      const entries = await readLedger(cwd);
      const snap = snapshot(entries, price, new Date().toISOString());
      const apiKey = process.env['ANTHROPIC_API_KEY'];
      const anthropic = apiKey && apiKey !== 'sk-ant-...' ? new Anthropic({ apiKey }) : undefined;
      const decision = await runDogCouncil({ strategy: preset, entries, snapshot: snap, dogdata, kraken: bridge, anthropic });
      await appendCouncil({ council_id: decision.council_id, ts: decision.ts, status: decision.status, payload: decision }, cwd);
      sse.broadcast({ kind: 'council', council_id: decision.council_id });
      return res.json({ ok: true, decision, mode: anthropic ? 'live' : 'mock' });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/council/accept', async (_req: Request, res: Response) => {
    try {
      const config = await loadConfig(cwd);
      if (!config) return res.status(400).json({ error: 'no config' });
      const preset = STRATEGIES[config.strategy];
      const latest = await latestCouncil(cwd);
      if (!latest || latest.status !== 'pending') return res.status(400).json({ error: 'no pending council' });
      const decision = latest.payload as { council_id: string; risk: { action: string; sleeve: 'trade' | 'realize' | 'hedge'; size_pct: number; veto: boolean } };
      if (decision.risk.veto || decision.risk.action === 'hold') {
        await appendCouncil({ council_id: decision.council_id, ts: new Date().toISOString(), status: 'rejected', payload: { ...decision, status: 'rejected' } }, cwd);
        return res.json({ ok: true, executed: false, reason: 'hold/veto' });
      }
      const price = await getPrice();
      if (!price) return res.status(502).json({ error: 'no price' });
      const entries = await readLedger(cwd);
      const snap = snapshot(entries, price, new Date().toISOString());
      const sleeve = decision.risk.sleeve as SleeveName;
      let entry: LedgerEntry;
      const action = decision.risk.action;

      if (action === 'hedge_open') {
        // Sizing: notional = (size_pct% of HODL mark value). Defensive only.
        const notional = Math.max(preset.min_kraken_order_usd, snap.sleeves.hodl.mark_value * (decision.risk.size_pct / 100));
        const r = await executor.openShort({
          futures_symbol: 'PF_DOGUSD',
          notional_usd: notional,
          price_usd: price,
          leverage: 1,
          ref: decision.council_id,
        });
        entry = r.entry;
      } else if (action === 'hedge_close') {
        // Close size_pct% of the current open short. dog field is negative for shorts.
        const openShortQty = Math.abs(snap.sleeves.hedge.dog);
        const dogToCover = openShortQty * (decision.risk.size_pct / 100);
        if (dogToCover <= 0) return res.json({ ok: true, executed: false, reason: 'no open hedge short to close' });
        const r = await executor.closeShort({
          futures_symbol: 'PF_DOGUSD',
          dog_qty: dogToCover,
          price_usd: price,
          ref: decision.council_id,
        });
        entry = r.entry;
      } else if (action === 'buy' || action === 'rebuy') {
        const base = snap.sleeves[sleeve].mark_value + snap.sleeves[sleeve].cost_basis_usd;
        const usd = Math.max(preset.min_kraken_order_usd, base * (decision.risk.size_pct / 100));
        const r = await executor.buy({ symbol: SYMBOL, usd_amount: usd, price_usd: price, sleeve, type: action === 'rebuy' ? 'rebuy' : 'trade', ref: decision.council_id });
        entry = r.entry;
      } else {
        // sell / realize
        const sourceDog = snap.sleeves[sleeve].dog;
        const dogToSell = sourceDog * (decision.risk.size_pct / 100);
        if (dogToSell <= 0) return res.json({ ok: true, executed: false, reason: 'no DOG in sleeve' });
        const r = await executor.sell({ symbol: SYMBOL, dog_qty: dogToSell, price_usd: price, sleeve, type: action === 'realize' ? 'realize' : 'trade', ref: decision.council_id });
        entry = r.entry;
      }
      await appendLedger(entry, cwd);
      await appendCouncil({ council_id: decision.council_id, ts: new Date().toISOString(), status: 'executed', payload: { ...decision, status: 'executed', executed_entry: entry } }, cwd);
      sse.broadcast({ kind: 'executed', council_id: decision.council_id });
      return res.json({ ok: true, executed: true, entry });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/council/reject', async (_req: Request, res: Response) => {
    try {
      const latest = await latestCouncil(cwd);
      if (!latest || latest.status !== 'pending') return res.status(400).json({ error: 'no pending council' });
      const payload = latest.payload as Record<string, unknown>;
      await appendCouncil({ council_id: latest.council_id, ts: new Date().toISOString(), status: 'rejected', payload: { ...payload, status: 'rejected' } }, cwd);
      sse.broadcast({ kind: 'rejected', council_id: latest.council_id });
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    try {
      const apiKey = process.env['ANTHROPIC_API_KEY'];
      if (!apiKey || apiKey === 'sk-ant-...') return res.status(400).json({ error: 'set ANTHROPIC_API_KEY in .env for chat' });
      const messages = (req.body?.messages ?? []) as { role: 'user' | 'assistant'; content: string }[];
      if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: 'messages required' });
      const status = await buildStatus();
      const client = new Anthropic({ apiKey });
      const ctx = JSON.stringify({
        strategy: status.strategy,
        latest_council: status.latest_council?.payload ?? null,
        portfolio: status.snapshot,
        today: status.today,
      });
      const resp = await client.messages.create({
        // Haiku 4.5: cheapest Claude 4.x — enough for a Q&A persona over
        // pre-fetched JSON context.
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 500,
        system: AGENT_SYSTEM + '\n\n## Current context (JSON):\n' + ctx,
        messages,
      });
      let answer = '';
      for (const block of resp.content) if (block.type === 'text') answer += block.text;
      return res.json({ ok: true, answer: answer.trim() });
    } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  });

  // ── SSE ────────────────────────────────────────────────────────────────

  const sse = createSseBroadcaster();
  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    const unsubscribe = sse.subscribe((msg) => {
      res.write('event: update\ndata: ' + JSON.stringify(msg) + '\n\n');
    });
    req.on('close', () => { clearInterval(ping); unsubscribe(); res.end(); });
  });

  // File watcher: when ledger or councils change, broadcast.
  watchSilently(join(cwd, '.marketmind', 'ledger.jsonl'), () => sse.broadcast({ kind: 'ledger' }));
  watchSilently(join(cwd, '.marketmind', 'councils.jsonl'), () => sse.broadcast({ kind: 'council' }));

  // ── Static dashboard ───────────────────────────────────────────────────

  const dashDist = opts.dashboardDist ? resolve(opts.dashboardDist) : resolve(cwd, 'packages', 'dashboard', 'dist');
  if (existsSync(dashDist)) {
    app.use(express.static(dashDist));
    // SPA fallback — index.html for any non-/api route.
    app.get(/^(?!\/api).*/, (_req: Request, res: Response) => {
      res.sendFile(join(dashDist, 'index.html'));
    });
  } else {
    app.get('/', (_req: Request, res: Response) => {
      res.type('html').send(`<!doctype html><html><body style="font-family:system-ui;padding:2rem;max-width:680px">
        <h2>MarketMind server is running</h2>
        <p>Dashboard not built. From the repo root:</p>
        <pre style="background:#f4f4f4;padding:1rem">cd packages/dashboard
npm install
npm run build</pre>
        <p>Then refresh.</p>
        <p>API: <code>GET /api/status</code> · <code>GET /api/health</code></p>
      </body></html>`);
    });
  }

  return new Promise((resolveStart) => {
    const httpServer = app.listen(opts.port, () => {
      const url = 'http://localhost:' + opts.port;
      console.log('');
      console.log('  MarketMind dashboard ready  ' + url);
      console.log('');
      resolveStart({ close: () => httpServer.close(), url });
    });
  });
}

// ── SSE broadcaster ──

type SseMessage = { kind: string; [k: string]: unknown };

function createSseBroadcaster(): { broadcast: (m: SseMessage) => void; subscribe: (fn: (m: SseMessage) => void) => () => void } {
  const subs = new Set<(m: SseMessage) => void>();
  return {
    broadcast: (m) => { for (const fn of subs) try { fn(m); } catch { /* ignore */ } },
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
  };
}

const DAY_INDEX: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_LABEL: Record<string, string> = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

function nextBuyHint(config: { mode: string; dca?: { days_of_week?: string[]; amount_usd: number; day_of_month?: number }; total_deposit_usd: number }): { label: string; days_to_go: number; day: string } | null {
  if (config.mode === 'lump') {
    return { label: 'Lump sum — allocate when ready', days_to_go: 0, day: '' };
  }
  if (!config.dca) return null;

  // Monthly DCA: compute days until next day-of-month occurrence
  if (config.mode === 'dca_monthly') {
    const dom = config.dca.day_of_month ?? 1;
    const now = new Date();
    const todayDom = now.getUTCDate();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), dom));
    if (todayDom > dom) next.setUTCMonth(next.getUTCMonth() + 1);
    const diffMs = next.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), todayDom);
    const days_to_go = Math.max(0, Math.round(diffMs / 86400000));
    const label = days_to_go === 0
      ? `Today (day ${dom} of month) — buy $${config.dca.amount_usd.toFixed(2)}`
      : `Day ${dom} of next month (in ${days_to_go} day${days_to_go === 1 ? '' : 's'}) — buy $${config.dca.amount_usd.toFixed(2)}`;
    return { label, days_to_go, day: `day_${dom}` };
  }

  // Weekly DCA
  const today = new Date().getUTCDay();
  let best: { day: string; diff: number } | null = null;
  for (const day of config.dca.days_of_week ?? []) {
    const wanted = DAY_INDEX[day];
    if (wanted === undefined) continue;
    const diff = (wanted - today + 7) % 7;
    if (!best || diff < best.diff) best = { day, diff };
  }
  if (!best) return null;
  const label = best.diff === 0
    ? 'Today (' + DAY_LABEL[best.day] + ') — buy $' + config.dca.amount_usd.toFixed(2)
    : DAY_LABEL[best.day] + ' (in ' + best.diff + ' day' + (best.diff === 1 ? '' : 's') + ') — buy $' + config.dca.amount_usd.toFixed(2);
  return { label, days_to_go: best.diff, day: best.day };
}

function watchSilently(path: string, onChange: () => void): void {
  // node:fs.watch on a non-existent file throws — guard by checking parent dir
  // and re-watching on the file once it appears.
  let timer: NodeJS.Timeout | null = null;
  const tryWatch = () => {
    try {
      if (!existsSync(path)) {
        timer = setTimeout(tryWatch, 1000);
        return;
      }
      statSync(path);
      const w = watch(path, () => onChange());
      w.on('error', () => {/* swallow; will recover on next change */});
    } catch {
      timer = setTimeout(tryWatch, 1000);
    }
  };
  tryWatch();
  // process exit cleanup
  process.on('exit', () => { if (timer) clearTimeout(timer); });
}
