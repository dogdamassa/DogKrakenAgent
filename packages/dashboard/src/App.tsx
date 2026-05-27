import { useCallback, useEffect, useRef, useState } from 'react';
import { Onboarding } from './Onboarding';

type Sleeve = { sleeve: string; dog: number; cost_basis_usd: number; mark_value: number; unrealized_pnl: number; realized_pnl: number };
type Trade = { ts: string; type: string; sleeve: string; side: string; dog_qty: number; usd_amount: number; price_usd: number; source: string };
type CouncilPayload = {
  macro: { regime: string; conviction: number; thesis: string; signals?: { btc_dominance_pct: number | null; btc_24h_pct: number | null } };
  onchain: { bias: string; conviction: number; thesis: string; signals?: { top10_holder_pct: number | null; whale_buys_24h: number | null; whale_sells_24h: number | null; holders_total: number | null; hodl_pump_vs_cost_pct: number | null } };
  orderbook: { bias: string; conviction: number; thesis: string; signals?: { ob_imbalance: number | null; biggest_buy_wall_dog: number | null; biggest_buy_wall_usd: number | null; biggest_sell_wall_dog: number | null; biggest_sell_wall_usd: number | null; spread_bp: number | null; slippage_1k_pct: number | null } };
  risk: { action: string; sleeve: string; size_pct: number; veto: boolean; rationale: string; triggers_hit: string[] };
};
type DcaProgram = {
  id: string;
  amount_usd: number;
  splits: number;
  per_buy_usd: number;
  splits_remaining: number;
  drop_trigger_pct: number;
  ref_price_usd: number;
  created_at: string;
  expires_at: string;
  last_fire_at: string | null;
  fires: Array<{ ts: string; price_usd: number; ledger_ref: string }>;
  status: 'active' | 'completed' | 'expired';
};
type ProgramsState = { ok: boolean; active: DcaProgram[]; recent: DcaProgram[] };

type ArbOpp = { spread_pct: number; sell_venue: 'kraken' | 'dogswap_l1'; buy_venue: 'kraken' | 'dogswap_l1'; kraken_price_usd: number; l1_price_usd: number; max_size_dog: number; gross_profit_usd: number; fee_estimate_usd: number; net_profit_usd: number; fetched_at: string };
type ArbState = {
  ok: boolean;
  kraken_price_usd: number;
  l1_price_usd: number;
  spread_pct: number;
  threshold_pct: number;
  kraken_dog_inventory: number;
  l1_dog_inventory: number;
  opportunity: ArbOpp | null;
  history: { ts: string; size_dog: number; realized_profit_usd: number; opp: ArbOpp; ref?: string }[];
  summary: { cycles: number; total_profit_usd: number };
  price_sources?: { kraken: string; dotswap: string; btc_usd: number | null };
};

type BacktestRow = {
  strategy_id: string;
  total_pnl_pct: number;
  total_invested: number;
  buys_count: number;
  realize_fires: number;
  hedge_opens: number;
  hedge_closes: number;
  hedge_pnl: number;
  buy_dog_price_change_pct: number;
};
type Backtest = {
  ok: boolean;
  plan: { mode: string; amount_usd: number; day_of_month?: number; buys_per_week?: number; days_of_week?: string[] };
  matrix: Record<string, Record<string, BacktestRow>>;
  best_pump?: { peak_pct: number; start_ts: number; end_ts: number } | null;
};

type MarketContext = {
  btc_usd: number | null;
  btc_24h_pct: number | null;
  btc_dominance_pct: number | null;
  dog_kraken_usd: number | null;
  dog_24h_pct: number | null;
  dog_volume_24h_usd: number;
  dog_total_holders: number | null;
  wall_alert: { side: 'buy' | 'sell'; dog_qty: number; usd: number; price: number } | null;
};

type Status = {
  ok: boolean;
  config: { strategy: string; mode: 'lump' | 'dca' | 'dca_monthly'; total_deposit_usd: number; dca?: { amount_usd: number; buys_per_week?: number; days_of_week?: string[]; day_of_month?: number } } | null;
  strategy: { id: string; name: string; tagline: string; realize_trigger_pct: number; allocation: Record<string, number>; hedge_enabled?: boolean; hedge_trigger_pct?: number; hedge_size_pct_of_hodl?: number; hedge_close_pct?: number; hedge_stop_pct?: number } | null;
  snapshot: {
    price_usd: number;
    sleeves: Record<string, Sleeve>;
    total_dog: number; total_cost_basis: number; total_realized: number;
    total_mark: number; total_unrealized: number; total_pnl_pct: number;
  } | null;
  latest_council: { council_id: string; ts: string; status: string; payload: CouncilPayload } | null;
  today: { price: number | null; price_24h_pct: number | null; biggest_buy_wall_usd: number | null; biggest_sell_wall_usd: number | null; whales_24h: number };
  market: MarketContext | null;
  next_buy: { label: string; days_to_go: number; day: string } | null;
};

type OrderbookRow = { price: number; volume: number; usd: number };
type Orderbook = { ok: boolean; ts: string; bids: OrderbookRow[]; asks: OrderbookRow[] };
type Tx = { txid: string; ts: string; amount: number; amount_usd?: number; type: string; severity?: string };

const DAY_LABEL: Record<string, string> = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [ob, setOb] = useState<Orderbook | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [bt, setBt] = useState<Backtest | null>(null);
  const [arb, setArb] = useState<ArbState | null>(null);
  const [briefings, setBriefings] = useState<Array<{ ts: string; council_id: string; payload: CouncilPayload }>>([]);
  const [programs, setPrograms] = useState<ProgramsState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [topupOpen, setTopupOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [statusRes, histRes] = await Promise.all([
        fetch('/api/status').then((r) => r.json() as Promise<Status>),
        fetch('/api/history?limit=100').then((r) => r.json() as Promise<{ trades: Trade[]; councils: Array<{ ts: string; council_id: string; status: string; payload: CouncilPayload }> }>),
      ]);
      setStatus(statusRes);
      setTrades(histRes.trades || []);
      setBriefings((histRes.councils || []).filter((c) => c.status === 'advisory').slice(0, 5));
      setErr(null);
    } catch (e) { setErr((e as Error).message); }
  }, []);

  const refreshOb = useCallback(async () => {
    try {
      const r = await fetch('/api/orderbook?depth=6');
      if (!r.ok) return;
      setOb(await r.json());
    } catch { /* ignore */ }
  }, []);

  const refreshTx = useCallback(async () => {
    try {
      const r = await fetch('/api/dogdata-tx');
      if (!r.ok) return;
      const j = await r.json() as { txs: Tx[] };
      setTxs(j.txs || []);
    } catch { /* ignore */ }
  }, []);

  const refreshBt = useCallback(async () => {
    try {
      const r = await fetch('/api/backtest');
      if (!r.ok) return;
      setBt(await r.json());
    } catch { /* ignore */ }
  }, []);

  const refreshPrograms = useCallback(async () => {
    try {
      const r = await fetch('/api/programs');
      if (!r.ok) return;
      setPrograms(await r.json());
    } catch { /* ignore */ }
  }, []);

  const refreshArb = useCallback(async () => {
    try {
      const r = await fetch('/api/arb');
      if (!r.ok) return;
      setArb(await r.json());
    } catch { /* ignore */ }
  }, []);

  // Initial load + SSE + polling
  useEffect(() => {
    refresh(); refreshOb(); refreshTx(); refreshBt(); refreshArb(); refreshPrograms();
    const es = new EventSource('/api/events');
    es.addEventListener('update', () => { refresh(); refreshBt(); refreshArb(); refreshPrograms(); });
    const polls = setInterval(refresh, 20_000);
    const obPoll = setInterval(refreshOb, 10_000);
    const txPoll = setInterval(refreshTx, 15_000);
    const btPoll = setInterval(refreshBt, 5 * 60_000);   // refresh hourly cache
    const arbPoll = setInterval(refreshArb, 30_000);
    const programPoll = setInterval(refreshPrograms, 60_000);
    return () => { es.close(); clearInterval(polls); clearInterval(obPoll); clearInterval(txPoll); clearInterval(btPoll); clearInterval(arbPoll); clearInterval(programPoll); };
  }, [refresh, refreshOb, refreshTx, refreshBt, refreshArb, refreshPrograms]);

  // Auto-run a fresh council every 90s while page is open — keeps agents "alive"
  useEffect(() => {
    if (!status?.ok) return;
    const id = setInterval(() => {
      fetch('/api/council', { method: 'POST' }).then(() => refresh()).catch(() => {});
    }, 90_000);
    return () => clearInterval(id);
  }, [status?.ok, refresh]);

  async function action(path: string, label: string, body?: Record<string, unknown>) {
    setBusy(label);
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({ error: r.statusText }));
        throw new Error(j.error || r.statusText);
      }
      await refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }

  if (!status) return <div className="app"><div className="empty">Loading…</div></div>;
  if (!status.ok || !status.config) return <Onboarding onDone={refresh} />;

  const snap = status.snapshot;
  const t = status.today;
  const lc = status.latest_council;
  const cfg = status.config;
  const hasAnyTrade = trades.length > 0;
  const isPending = lc?.status === 'pending' && lc.payload.risk.action !== 'hold' && !lc.payload.risk.veto;
  const sinceCouncil = lc ? sinceSecs(lc.ts) : null;
  // Total deposited = sum of all USD on spot buy entries (excludes hedge collateral
  // which is margin, not deposit). Counts only buys, not sells.
  const totalDeposited = trades
    .filter((tr) => tr.sleeve !== 'hedge' && tr.side === 'buy')
    .reduce((s, tr) => s + tr.usd_amount, 0);
  // Realized PnL math: unrealized (current value − remaining cost) + realized
  // (profit from sells). This is the same number used in the Sleeves panel.
  const pnlUsd = snap ? (snap.total_unrealized + snap.total_realized) : 0;
  const pnlPct = totalDeposited > 0 ? (pnlUsd / totalDeposited) * 100 : 0;
  // Current equity = total mark + realized cash. We don't track "cash" directly;
  // for display we use (deposited + PnL).
  const currentValue = totalDeposited + pnlUsd;

  // Primary CTA logic — what's the *one* most important action right now?
  const primary = computePrimary({ cfg, hasAnyTrade, isPending, lc, busy });

  return (
    <div className="app">
      <header className="hero">
        <div>
          <h1>DOG MarketMind</h1>
          <div className="hero-sub">
            {status.strategy?.name} ·{' '}
            {cfg.mode === 'lump' && <>Lump ${cfg.total_deposit_usd}</>}
            {cfg.mode === 'dca_monthly' && <>${cfg.dca?.amount_usd.toFixed(0)}/month on day {cfg.dca?.day_of_month}</>}
            {cfg.mode === 'dca' && <>${cfg.dca?.amount_usd.toFixed(0)} × {cfg.dca?.buys_per_week}/wk on {(cfg.dca?.days_of_week ?? []).map((d) => DAY_LABEL[d]).join(', ')}</>}
          </div>
        </div>
        <div className="hero-right">
          <div className="totals">
            <div className="totals-grid">
              <div className="totals-cell">
                <div className="totals-label">Deposited</div>
                <div className="totals-value">${totalDeposited.toFixed(2)}</div>
              </div>
              <div className="totals-cell">
                <div className="totals-label">Value now</div>
                <div className="totals-value">${currentValue.toFixed(2)}</div>
              </div>
              <div className="totals-cell">
                <div className="totals-label">PnL</div>
                <div className={'totals-value ' + (pnlUsd >= 0 ? 'pos' : 'neg')}>
                  {pnlUsd >= 0 ? '+' : ''}${pnlUsd.toFixed(2)}
                  <span className="totals-pct"> ({pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%)</span>
                </div>
              </div>
            </div>
          </div>
          <button className="btn btn-primary topup-btn" onClick={() => setTopupOpen(true)}>+ Add funds</button>
        </div>
      </header>
      {status.next_buy && (cfg.mode === 'dca' || cfg.mode === 'dca_monthly') && (
        <div className="next-buy-strip">
          <span className="muted">Next scheduled buy:</span> <b>{status.next_buy.label}</b>
        </div>
      )}
      {topupOpen && status.strategy && (
        <TopUpModal
          defaultAmount={100}
          allocation={{
            hodl: status.strategy.allocation.hodl ?? 0.6,
            realize: status.strategy.allocation.realize ?? 0.25,
            trade: status.strategy.allocation.trade ?? 0.15,
          }}
          currentPrice={status.market?.dog_kraken_usd ?? t.price ?? 0}
          onClose={() => setTopupOpen(false)}
          busy={!!busy}
          onLump={async (amount) => {
            setTopupOpen(false);
            await action('/api/dca', 'topup', { amount });
          }}
          onDcaProgram={async (amount, splits) => {
            setTopupOpen(false);
            await action('/api/topup-program', 'program', { amount_usd: amount, splits });
            await refreshPrograms();
          }}
        />
      )}

      {/* Primary action — biggest button on the page */}
      <div className="primary-action">
        <button className="big-cta" disabled={!!busy || primary.disabled} onClick={() => primary.onClick && primary.onClick()}>
          <div className="big-cta-label">{busy === primary.busyKey ? '…' : primary.label}</div>
          <div className="big-cta-sub">{primary.sub}</div>
        </button>
        <div className="secondary-actions">
          <button className="btn" disabled={!!busy} onClick={() => action('/api/council', 'council')} title="Re-run the multi-agent council with fresh market data">
            {busy === 'council' ? '…' : '↻ Update analysis'}
          </button>
          {(cfg.mode === 'dca' || cfg.mode === 'dca_monthly') && hasAnyTrade && (
            <button className="btn" disabled={!!busy} onClick={() => action('/api/dca', 'dca', cfg.mode === 'dca_monthly' ? { amount: cfg.dca?.amount_usd } : undefined)} title="Force a buy now even if today isn't scheduled">
              {busy === 'dca' ? '…' : 'Buy now off-schedule'}
            </button>
          )}
        </div>
      </div>

      {/* MARKET DATA — single panel with the numbers that matter */}
      {status.market && (
        <div className="zone market-bar">
          <div className="market-cell">
            <div className="cell-label">🐶 $DOG</div>
            <div className="cell-main">${fmtPrice(status.market.dog_kraken_usd ?? t.price)}</div>
            <div className={'cell-sub ' + ((status.market.dog_24h_pct ?? 0) >= 0 ? 'pos' : 'neg')}>
              {fmtSigned(status.market.dog_24h_pct ?? 0)}% 24h
            </div>
          </div>
          <div className="market-cell">
            <div className="cell-label">₿ BTC</div>
            <div className="cell-main">${status.market.btc_usd ? Math.round(status.market.btc_usd).toLocaleString('en-US') : '—'}</div>
            <div className={'cell-sub ' + ((status.market.btc_24h_pct ?? 0) >= 0 ? 'pos' : 'neg')}>
              {fmtSigned(status.market.btc_24h_pct ?? 0)}% 24h · dom {status.market.btc_dominance_pct?.toFixed(1) ?? '—'}%
            </div>
          </div>
          <div className="market-cell">
            <div className="cell-label">📊 Volume 24h</div>
            <div className="cell-main">${fmtUsdShort(status.market.dog_volume_24h_usd)}</div>
            <div className="cell-sub muted">across 17 venues · dogdata.xyz</div>
          </div>
          <div className="market-cell">
            <div className="cell-label">👥 Holders</div>
            <div className="cell-main">{status.market.dog_total_holders ? status.market.dog_total_holders.toLocaleString('en-US') : '—'}</div>
            <div className="cell-sub muted">unique addresses · dogdata.xyz</div>
          </div>
          <div className="market-cell">
            <div className="cell-label">🐳 Whales 24h</div>
            <div className="cell-main">{t.whales_24h}</div>
            <div className="cell-sub muted">transfers ≥ 5M $DOG</div>
          </div>
        </div>
      )}

      {/* KRAKEN ORDERBOOK — top 5 each side with walls highlighted */}
      {ob && (
        <div className="zone orderbook-zone">
          <div className="panel-head">
            📊 Kraken orderbook (DOG/USD) <span className="muted small">live · refreshes every 10s</span>
          </div>
          <OrderbookView ob={ob} />
        </div>
      )}

      {/* The 3 specialists + risk officer */}
      <div className="zone agents-zone">
        <div className="panel-head">
          3 specialists + risk officer
          <span className="muted small">
            {sinceCouncil != null ? 'updated ' + relSecs(sinceCouncil) : 'no analysis yet'} · auto-refresh every 90s
            <span className={'pulse' + (sinceCouncil != null && sinceCouncil < 5 ? ' on' : '')} />
          </span>
        </div>
        {lc ? (
          <div className="agents-grid">
            <AgentCard
              name="🌐 Macro"
              role="BTC, dominance, regime"
              stance={lc.payload.macro.regime.toUpperCase()}
              conviction={lc.payload.macro.conviction}
              thesis={lc.payload.macro.thesis}
            />
            <AgentCard
              name="🐳 On-chain"
              role="Holders, whales, concentration"
              stance={lc.payload.onchain.bias.toUpperCase()}
              conviction={lc.payload.onchain.conviction}
              thesis={lc.payload.onchain.thesis}
            />
            <AgentCard
              name="📊 Orderbook"
              role="Kraken walls, spread, slippage"
              stance={lc.payload.orderbook.bias.toUpperCase()}
              conviction={lc.payload.orderbook.conviction}
              thesis={lc.payload.orderbook.thesis}
            />
            <AgentCard
              name="🛡 Risk officer"
              role="Synthesizes + only agent that can act"
              stance={lc.payload.risk.action.toUpperCase() + (lc.payload.risk.veto ? ' · VETO' : '')}
              conviction={lc.payload.risk.veto ? -1 : (lc.payload.risk.action === 'hold' ? 0 : 1)}
              thesis={lc.payload.risk.rationale}
            />
          </div>
        ) : (
          <div className="empty small">Click <b>↻ Update analysis</b> above to get the first read.</div>
        )}

        {/* Council suggestion (only show when actionable) */}
        {lc && isPending && (
          <div className="council-suggestion">
            <div className="suggestion-title">
              Suggestion: {lc.payload.risk.action.toUpperCase()} {lc.payload.risk.size_pct}% of sleeve {lc.payload.risk.sleeve.toUpperCase()}
            </div>
            <div className="suggestion-why">{lc.payload.risk.rationale}</div>
            <div className="actions">
              <button className="btn btn-primary" disabled={!!busy} onClick={() => action('/api/council/accept', 'accept')}>
                {busy === 'accept' ? '…' : 'Accept'}
              </button>
              <button className="btn btn-ghost" disabled={!!busy} onClick={() => action('/api/council/reject', 'reject')}>Skip</button>
            </div>
          </div>
        )}
      </div>

      {/* SLEEVES */}
      <div className="zone sleeves">
        <div className="panel-head">Your $DOG · 4 sleeves</div>
        <table>
          <thead><tr><th>Sleeve</th><th>DOG</th><th>Cost ($)</th><th>Value ($)</th><th>Unreal ($)</th><th>Realized ($)</th></tr></thead>
          <tbody>
            {snap && (['hodl', 'realize', 'trade', 'hedge'] as const).map((k) => {
              const s = snap.sleeves[k]!;
              const isHedge = k === 'hedge';
              const hedgeOpen = isHedge && s.dog !== 0;
              const dogDisplay = isHedge
                ? (hedgeOpen ? `short ${fmtNum(Math.abs(s.dog), 0)}` : 'no short')
                : fmtNum(s.dog, 0);
              const costLabel = isHedge && hedgeOpen ? `coll $${fmtNum(s.cost_basis_usd, 2)}` : (isHedge ? '—' : fmtNum(s.cost_basis_usd, 2));
              return (
                <tr key={k} className={isHedge && !hedgeOpen ? 'sleeve-row muted' : 'sleeve-row'}>
                  <td><span className="sleeve-name"><span className={'dot dot-' + k} />{k.toUpperCase()}<span className="muted small"> {sleevePurpose(k)}</span></span></td>
                  <td>{dogDisplay}</td>
                  <td>{costLabel}</td>
                  <td>{isHedge && !hedgeOpen ? '—' : fmtNum(s.mark_value, 2)}</td>
                  <td className={s.unrealized_pnl >= 0 ? 'pos' : 'neg'}>{isHedge && !hedgeOpen ? '—' : fmtSigned2(s.unrealized_pnl)}</td>
                  <td className={s.realized_pnl >= 0 ? 'pos' : 'neg'}>{fmtSigned2(s.realized_pnl)}</td>
                </tr>
              );
            })}
            {snap && (
              <tr className="total">
                <td>TOTAL</td>
                <td>{fmtNum(snap.total_dog, 0)}</td>
                <td>{fmtNum(snap.total_cost_basis, 2)}</td>
                <td>{fmtNum(snap.total_mark, 2)}</td>
                <td className={snap.total_unrealized >= 0 ? 'pos' : 'neg'}>{fmtSigned2(snap.total_unrealized)}</td>
                <td className={snap.total_realized >= 0 ? 'pos' : 'neg'}>{fmtSigned2(snap.total_realized)}</td>
              </tr>
            )}
          </tbody>
        </table>
        {snap && (
          <div className="pnl-line">
            PnL total: <b className={snap.total_pnl_pct >= 0 ? 'pos' : 'neg'}>{fmtSigned2(snap.total_unrealized + snap.total_realized)} ({fmtSignedPct(snap.total_pnl_pct)})</b>{' '}
            · $DOG ${fmtPrice(t.price)} {t.price_24h_pct != null && <span className={t.price_24h_pct >= 0 ? 'pos small' : 'neg small'}>({fmtSigned2(t.price_24h_pct)}%)</span>}
          </div>
        )}
      </div>

      {/* ACTIVE DCA PROGRAMS — dip-buy budgets waiting to fire */}
      {programs && programs.active.length > 0 && (
        <div className="zone programs">
          <div className="panel-head">
            🧊 Active DCA programs <span className="muted small">fires on −5% dips, 30-day TTL</span>
          </div>
          <div className="programs-list">
            {programs.active.map((p) => {
              const expiresIn = Math.max(0, Math.round((new Date(p.expires_at).getTime() - Date.now()) / 86400000));
              const triggerPrice = p.ref_price_usd * (1 - p.drop_trigger_pct / 100);
              return (
                <div key={p.id} className="program">
                  <div className="prog-head">
                    <b>${p.amount_usd}</b> · {p.splits}× of <b>${p.per_buy_usd.toFixed(2)}</b>
                    <span className="muted small"> · created {relTime(p.created_at)} · expires in {expiresIn}d</span>
                  </div>
                  <div className="prog-body small">
                    <div className="muted">Ref price: ${p.ref_price_usd.toFixed(6)} → fires when DOG ≤ <b>${triggerPrice.toFixed(6)}</b></div>
                    <div>
                      <b>{p.splits - p.splits_remaining}/{p.splits}</b> chunks fired
                      {p.last_fire_at && <span className="muted"> · last fire {relTime(p.last_fire_at)}</span>}
                    </div>
                  </div>
                  <div className="actions">
                    <button className="btn btn-ghost small" onClick={() => action('/api/program/' + p.id + '/cancel', 'cancel-' + p.id)}>Cancel</button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SCHEDULED BRIEFINGS — analysts speak 3×/day on their own */}
      {briefings.length > 0 && (
        <div className="zone briefings">
          <div className="panel-head">
            🗞 Today's briefings <span className="muted small">analysts speak 3×/day on schedule</span>
          </div>
          <div className="briefings-list">
            {briefings.map((b) => (
              <div key={b.council_id} className="briefing">
                <div className="brief-head">
                  <span className="muted small">{relTime(b.ts)} · council {b.council_id}</span>
                  <span className={'badge regime-' + b.payload.macro.regime}>{b.payload.macro.regime.toUpperCase()}</span>
                </div>
                <div className="brief-body">
                  <div><b>🌐 Macro:</b> <span className="muted">{b.payload.macro.thesis}</span></div>
                  <div><b>🐳 On-chain:</b> <span className="muted">{b.payload.onchain.thesis}</span></div>
                  <div><b>📊 Orderbook:</b> <span className="muted">{b.payload.orderbook.thesis}</span></div>
                  <div><b>🛡 Risk:</b> <b>{b.payload.risk.action.toUpperCase()}</b> {b.payload.risk.sleeve.toUpperCase()} · <span className="muted">{b.payload.risk.rationale}</span></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ARBITRAGE — Kraken CEX vs Dogswap L1 */}
      {arb?.ok && (
        <div className="zone arb">
          <div className="panel-head">
            🔄 Arbitrage <span className="muted small">Kraken CEX ↔ swap.dogofbitcoin.com (L1)</span>
          </div>
          <div className="arb-row">
            <div className="arb-cell">
              <div className="cell-label">Kraken</div>
              <div className="cell-main">${fmtPrice(arb.kraken_price_usd)}</div>
              <div className="cell-sub">{fmtNum(arb.kraken_dog_inventory, 0)} DOG inv</div>
              {arb.price_sources && (
                <div className="src-tag" title="Price source">
                  {arb.price_sources.kraken === 'kraken-cli' ? '✓ kraken CLI' : 'fallback'}
                </div>
              )}
            </div>
            <div className="arb-cell">
              <div className="cell-label">Spread</div>
              <div className={'cell-main ' + (arb.spread_pct >= arb.threshold_pct ? 'pos' : 'muted')}>{fmtSigned2(arb.spread_pct)}%</div>
              <div className="cell-sub">trigger ≥ {arb.threshold_pct}%</div>
            </div>
            <div className="arb-cell">
              <div className="cell-label">DotSwap (L1)</div>
              <div className="cell-main">${fmtPrice(arb.l1_price_usd)}</div>
              <div className="cell-sub">{fmtNum(arb.l1_dog_inventory, 0)} DOG inv</div>
              {arb.price_sources && (
                <div className="src-tag" title="Price source">
                  {arb.price_sources.dotswap === 'dotswap-api' ? '✓ DotSwap API' : 'fallback'}
                </div>
              )}
            </div>
          </div>
          {arb.opportunity ? (
            <div className="arb-opp">
              <div className="opp-headline">
                <b>Opportunity:</b> sell {arb.opportunity.max_size_dog.toFixed(0)} DOG on <b>{arb.opportunity.sell_venue === 'kraken' ? 'KRAKEN' : 'DOGSWAP (L1)'}</b>,
                buy same on <b>{arb.opportunity.buy_venue === 'kraken' ? 'KRAKEN' : 'DOGSWAP (L1)'}</b>
              </div>
              <div className="opp-detail muted">
                Gross +${arb.opportunity.gross_profit_usd.toFixed(2)} · fees ≈ ${arb.opportunity.fee_estimate_usd.toFixed(2)} ·
                <b className={arb.opportunity.net_profit_usd >= 0 ? ' pos' : ' neg'}> net {arb.opportunity.net_profit_usd >= 0 ? '+' : ''}${arb.opportunity.net_profit_usd.toFixed(2)}</b>
              </div>
              <div className="actions">
                <button className="btn btn-primary" disabled={!!busy} onClick={() => action('/api/arb/accept', 'arb', { size_dog: arb.opportunity?.max_size_dog })}>
                  {busy === 'arb' ? '…' : 'Run arb cycle'}
                </button>
              </div>
            </div>
          ) : (
            <div className="empty small">
              {arb.kraken_dog_inventory === 0 && arb.l1_dog_inventory === 0
                ? 'Add some DOG inventory on either venue to unlock arb cycles.'
                : `No opportunity right now (spread ${arb.spread_pct.toFixed(2)}% < ${arb.threshold_pct}% threshold).`}
            </div>
          )}
          {arb.summary.cycles > 0 && (
            <div className="arb-summary muted small">
              {arb.summary.cycles} cycle{arb.summary.cycles === 1 ? '' : 's'} executed · total realized
              <b className={arb.summary.total_profit_usd >= 0 ? ' pos' : ' neg'}> {arb.summary.total_profit_usd >= 0 ? '+' : ''}${arb.summary.total_profit_usd.toFixed(2)}</b>
            </div>
          )}
        </div>
      )}

      {/* STRATEGY COMPARISON — what each strategy would have done over time */}
      {bt && (
        <div className="zone backtest">
          <div className="panel-head">
            What if you had used each strategy
            <span className="muted small">
              {bt.plan.mode === 'lump' && `lump $${bt.plan.amount_usd}`}
              {bt.plan.mode === 'dca_monthly' && `$${bt.plan.amount_usd}/month on day ${bt.plan.day_of_month}`}
              {bt.plan.mode === 'dca' && `$${bt.plan.amount_usd} × ${bt.plan.buys_per_week}/wk`}
              {' · paper backtest on Kraken daily OHLC'}
            </span>
          </div>
          <table className="bt-table">
            <thead>
              <tr>
                <th>Strategy</th>
                {Object.keys(bt.matrix).map((p) => <th key={p}>{p}</th>)}
              </tr>
            </thead>
            <tbody>
              {(['diamond_paws', 'top_dog', 'alpha_hunter'] as const).map((sid) => (
                <tr key={sid}>
                  <td className="bt-strat">
                    {sid === 'diamond_paws' ? '💎 Diamond Paws' : sid === 'top_dog' ? '🐕 Top Dog' : '🎯 Alpha Hunter'}
                  </td>
                  {Object.entries(bt.matrix).map(([p, row]) => {
                    const cell = row[sid];
                    if (!cell) return <td key={p}>—</td>;
                    const acted = cell.realize_fires > 0 || cell.hedge_opens > 0;
                    return (
                      <td key={p} className={cell.total_pnl_pct >= 0 ? 'pos' : 'neg'} title={`${cell.buys_count} buys · ${cell.realize_fires} realize fires · ${cell.hedge_opens} hedge opens · hedge PnL $${cell.hedge_pnl}`}>
                        <div>{cell.total_pnl_pct >= 0 ? '+' : ''}{cell.total_pnl_pct.toFixed(1)}%</div>
                        <div className="bt-activity muted small">
                          {acted ? `R:${cell.realize_fires} H:${cell.hedge_opens}` : 'no triggers'}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr className="bt-baseline">
                <td className="bt-strat muted small">Buy & hold $DOG <span className="muted">(no strategy)</span></td>
                {Object.entries(bt.matrix).map(([p, row]) => {
                  const ref = row['top_dog']?.buy_dog_price_change_pct;
                  if (ref === undefined) return <td key={p}>—</td>;
                  return (
                    <td key={p} className={'small ' + (ref >= 0 ? 'pos' : 'neg')}>
                      {ref >= 0 ? '+' : ''}{ref.toFixed(1)}%
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
          <div className="bt-note muted small">
            <b>R:</b> realize sells fired · <b>H:</b> hedge opens · hover a cell for full breakdown.
            {bt.best_pump && (
              <> · <b>BEST_PUMP</b> column = the 90-day window with the biggest peak (+{bt.best_pump.peak_pct.toFixed(0)}%) found in 11 months of history — where strategies actually diverge.</>
            )}
            {(!bt.best_pump) && (
              <> · No qualifying pump window found in the dataset, so all strategies look identical (none of the realize/hedge triggers fire on a sustained downtrend).</>
            )}
          </div>
        </div>
      )}

      {/* Journey + Chat side by side on wide screens */}
      <div className="zone journey">
        <div className="panel-head">Your DOG journey</div>
        <div className="journey-steps">
          <Step n={1} label="Plan set" done sub={cfg.mode === 'lump' ? 'Lump $' + cfg.total_deposit_usd : 'DCA active'} />
          <Step n={2} label={cfg.mode === 'lump' ? 'Allocated' : 'Buys ongoing'} done={hasAnyTrade} sub={hasAnyTrade ? trades.filter((tr) => tr.type === 'dca' || tr.type === 'lump').length + ' buys' : 'pending'} />
          <Step n={3} label="Auto-realize" done={(snap?.sleeves.realize.realized_pnl ?? 0) !== 0} sub={'@ +' + (status.strategy?.realize_trigger_pct ?? 35) + '%'} />
          <Step n={4} label="DOG Card" locked sub="coming soon" />
        </div>
      </div>

      <div className="zone chat-zone">
        <div className="panel-head">Ask the Agent <span className="muted small">requires Anthropic key</span></div>
        <Chat />
      </div>

      {err && <div className="zone" style={{ borderColor: 'var(--red)' }}>{err}</div>}
    </div>
  );
}

// ── Sub-components ──

function OrderbookView({ ob }: { ob: Orderbook }) {
  // Use top 5 of each side for the visible ladder; compute wall thresholds on top 10.
  const bids = ob.bids.slice(0, 5);
  const asks = ob.asks.slice(0, 5);
  const top10 = [...ob.bids.slice(0, 10), ...ob.asks.slice(0, 10)];
  const avgUsd = top10.reduce((s, r) => s + r.usd, 0) / Math.max(top10.length, 1);
  const maxUsd = Math.max(...top10.map((r) => r.usd), 1);

  // A "wall" is a level whose USD notional is >= 1.5× the average of top 10.
  // A "high wall" is any level with >= 20M DOG sitting (gets the 🚨 badge).
  const isWall = (usd: number) => usd >= avgUsd * 1.5;
  const isHighWall = (volume: number) => volume >= 20_000_000;

  // Spread + slippage on a $1k market order against the ask side.
  const bestBid = ob.bids[0]?.price ?? 0;
  const bestAsk = ob.asks[0]?.price ?? 0;
  const spreadBp = bestBid > 0 && bestAsk > 0 ? ((bestAsk - bestBid) / bestBid) * 10000 : 0;

  let needed = 1000;        // USD we'd be spending
  let filledUsd = 0;
  let lastFillPrice = bestAsk;
  let levelsTraversed = 0;
  for (const lvl of ob.asks) {
    if (needed <= 0) break;
    const take = Math.min(lvl.usd, needed);
    filledUsd += take;
    needed -= take;
    lastFillPrice = lvl.price;
    levelsTraversed += 1;
  }
  const slippagePct = bestAsk > 0 ? ((lastFillPrice - bestAsk) / bestAsk) * 100 : 0;
  const couldFill1k = filledUsd >= 999;

  const renderRow = (r: { price: number; volume: number; usd: number }, side: 'bid' | 'ask', i: number) => {
    const wall = isWall(r.usd);
    const high = isHighWall(r.volume);
    return (
      <div key={side + i} className={'ob-row' + (wall ? ' ob-wall' : '') + (high ? ' ob-wall-high' : '')} style={{ ['--w' as string]: ((r.usd / maxUsd) * 100) + '%' }}>
        <span className={'ob-bar ' + side} />
        <span className={'ob-px ' + side}>${r.price.toFixed(6)}</span>
        <span className="ob-vol">{fmtUnits(r.volume)}</span>
        <span className="ob-usd">${fmtUsdShort(r.usd)}</span>
        {high ? <span className="ob-badge-high">🚨</span> : wall ? <span className="ob-badge-wall">WALL</span> : null}
      </div>
    );
  };

  return (
    <div>
      <div className="ob-summary">
        <span><b>Spread</b> {spreadBp.toFixed(1)} bp</span>
        <span className="muted">·</span>
        <span title="Estimated slippage if you market-buy $1000 worth of DOG right now">
          <b>$1k slippage</b> {couldFill1k ? `${slippagePct.toFixed(2)}% (${levelsTraversed} level${levelsTraversed === 1 ? '' : 's'})` : 'not fillable'}
        </span>
      </div>
      <div className="ob">
        <div className="ob-side ob-asks">
          {[...asks].reverse().map((r, i) => renderRow(r, 'ask', i))}
        </div>
        <div className="ob-mid"><span className="muted small">— spread —</span></div>
        <div className="ob-side ob-bids">
          {bids.map((r, i) => renderRow(r, 'bid', i))}
        </div>
      </div>
      <div className="ob-legend muted small">
        WALL = level ≥1.5× avg book depth · 🚨 = ≥20M DOG (high wall — careful, can move price ~20%)
      </div>
    </div>
  );
}

function AgentCard({ name, role, stance, conviction, thesis }: { name: string; role: string; stance: string; conviction: number; thesis: string }) {
  const tone = conviction > 0.2 ? 'pos' : conviction < -0.2 ? 'neg' : 'neutral';
  return (
    <div className={'agent ' + tone}>
      <div className="agent-head">
        <div className="agent-name">{name}</div>
        <div className="agent-role">{role}</div>
      </div>
      <div className="agent-stance">
        <span className="stance-pill">{stance}</span>
        <span className={'conv ' + (conviction >= 0 ? 'pos' : 'neg')}>{conviction >= 0 ? '+' : ''}{conviction.toFixed(2)}</span>
      </div>
      <div className="agent-thesis">{thesis}</div>
    </div>
  );
}

function Step({ n, label, sub, done, locked }: { n: number; label: string; sub: string; done?: boolean; locked?: boolean }) {
  return (
    <div className={'journey-step' + (done ? ' done' : '') + (locked ? ' locked' : '')}>
      <div className="journey-num">{done ? '✓' : locked ? '🔒' : n}</div>
      <div>
        <div className="journey-label">{label}</div>
        <div className="journey-sub">{sub}</div>
      </div>
    </div>
  );
}

function TopUpModal({ defaultAmount, allocation, currentPrice, busy, onClose, onLump, onDcaProgram }: {
  defaultAmount: number;
  allocation: { hodl: number; realize: number; trade: number };  // strategy allocation %
  currentPrice: number;  // for preview math
  busy: boolean;
  onClose: () => void;
  onLump: (amount: number) => void | Promise<void>;
  onDcaProgram: (amount: number, splits: 1 | 2 | 3) => void | Promise<void>;
}) {
  const [amount, setAmount] = useState<number>(defaultAmount);
  const [step, setStep] = useState<'choose' | 'lump-confirm' | 'splits' | 'dca-confirm'>('choose');
  const [splits, setSplits] = useState<1 | 2 | 3>(1);

  // Preview math — what the user is about to commit to.
  const sleeveSplit = {
    hodl: amount * allocation.hodl,
    realize: amount * allocation.realize,
    trade: amount * allocation.trade,
  };
  const estimatedDog = currentPrice > 0 ? amount / currentPrice : 0;
  const perBuy = amount / splits;
  const triggerPrice = currentPrice * 0.95;

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>+ Add ${amount} to your DOG plan</h3>
          <button className="modal-x" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          {/* Step 1: amount + mode */}
          {step === 'choose' && (
            <>
              <div className="row">
                <label>Amount (USD)</label>
                <input
                  type="number"
                  min={1}
                  value={amount}
                  onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))}
                  autoFocus
                />
              </div>
              <div className="modal-options">
                <button type="button" className="topup-option topup-lump"
                  disabled={busy || amount <= 0}
                  onClick={() => setStep('lump-confirm')}>
                  <div className="topup-opt-title">🎯 Comprar tudo de uma vez</div>
                  <div className="topup-opt-sub">
                    Compra ${amount} de DOG agora ao preço de mercado, dividido nos sleeves.
                  </div>
                </button>
                <button type="button" className="topup-option topup-dca"
                  disabled={busy || amount <= 0}
                  onClick={() => setStep('splits')}>
                  <div className="topup-opt-title">🧊 DCA (compra quando cair −5%)</div>
                  <div className="topup-opt-sub">
                    Programa de 30 dias: compra automaticamente quando DOG cair ≥5% da última referência (cooldown 24h).
                  </div>
                </button>
              </div>
            </>
          )}

          {/* Step 2A: lump preview + confirm */}
          {step === 'lump-confirm' && (
            <>
              <div className="modal-substep muted small">
                <button className="modal-back" onClick={() => setStep('choose')}>← back</button>
                Confirma a compra abaixo:
              </div>
              <div className="preview-card">
                <div className="preview-title">Você vai comprar ${amount} de DOG agora</div>
                <div className="preview-row"><span>Preço atual</span><b>${currentPrice.toFixed(6)}</b></div>
                <div className="preview-row"><span>DOG estimado</span><b>~{estimatedDog.toLocaleString('en-US', { maximumFractionDigits: 0 })} DOG</b></div>
                <hr className="preview-hr" />
                <div className="preview-row"><span>● HODL ({Math.round(allocation.hodl * 100)}%)</span><b>${sleeveSplit.hodl.toFixed(2)}</b></div>
                <div className="preview-row"><span>● REALIZE ({Math.round(allocation.realize * 100)}%)</span><b>${sleeveSplit.realize.toFixed(2)}</b></div>
                <div className="preview-row"><span>● TRADE ({Math.round(allocation.trade * 100)}%)</span><b>${sleeveSplit.trade.toFixed(2)}</b></div>
              </div>
              <div className="modal-actions">
                <button className="btn btn-ghost" onClick={() => setStep('choose')}>Cancelar</button>
                <button className="btn btn-primary" disabled={busy} onClick={() => onLump(amount)}>
                  {busy ? '…' : 'Confirmar e comprar'}
                </button>
              </div>
            </>
          )}

          {/* Step 2B: splits picker */}
          {step === 'splits' && (
            <>
              <div className="modal-substep muted small">
                <button className="modal-back" onClick={() => setStep('choose')}>← back</button>
                Em quantas compras dividir ${amount}?
              </div>
              <div className="modal-options three-cols">
                {[1, 2, 3].map((n) => (
                  <button key={n} type="button" className="topup-option topup-split"
                    disabled={busy || amount <= 0}
                    onClick={() => { setSplits(n as 1 | 2 | 3); setStep('dca-confirm'); }}>
                    <div className="topup-opt-title">{n}×</div>
                    <div className="topup-opt-sub">
                      {n === 1 ? `1 compra de $${amount.toFixed(0)}`
                        : `${n} compras de $${(amount / n).toFixed(0)} cada`}
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Step 3: DCA program preview + confirm */}
          {step === 'dca-confirm' && (
            <>
              <div className="modal-substep muted small">
                <button className="modal-back" onClick={() => setStep('splits')}>← back</button>
                Confirma o programa DCA:
              </div>
              <div className="preview-card">
                <div className="preview-title">Programa DCA de 30 dias</div>
                <div className="preview-row"><span>Total budget</span><b>${amount}</b></div>
                <div className="preview-row"><span>Em</span><b>{splits} compra{splits === 1 ? '' : 's'} de ${perBuy.toFixed(2)}</b></div>
                <div className="preview-row"><span>Preço de referência</span><b>${currentPrice.toFixed(6)}</b></div>
                <div className="preview-row"><span>Dispara quando</span><b>DOG ≤ ${triggerPrice.toFixed(6)} (−5%)</b></div>
                <div className="preview-row"><span>Cooldown</span><b>24h entre compras</b></div>
                <div className="preview-row"><span>Expira em</span><b>30 dias</b></div>
              </div>
              <div className="modal-actions">
                <button className="btn btn-ghost" onClick={() => setStep('splits')}>Cancelar</button>
                <button className="btn btn-primary" disabled={busy} onClick={() => onDcaProgram(amount, splits)}>
                  {busy ? '…' : 'Confirmar e criar programa'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Chat() {
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant'; content: string }[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatErr, setChatErr] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [messages]);

  async function send() {
    const text = input.trim();
    if (!text || sending) return;
    const next = [...messages, { role: 'user' as const, content: text }];
    setMessages(next); setInput(''); setSending(true); setChatErr(null);
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: next }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'chat failed');
      setMessages([...next, { role: 'assistant', content: j.answer }]);
    } catch (e) { setChatErr((e as Error).message); setMessages(next); } finally { setSending(false); }
  }

  return (
    <div className="chat">
      <div className="log" ref={logRef}>
        {messages.length === 0 && <div className="empty small">Try: <i>"why are we holding?"</i> or <i>"what triggers a realize?"</i></div>}
        {messages.map((m, i) => <div key={i} className={'msg role-' + m.role}>{m.content}</div>)}
        {chatErr && <div className="msg" style={{ color: 'var(--red)' }}>! {chatErr}</div>}
      </div>
      <div className="input-row">
        <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') send(); }} placeholder={sending ? 'thinking…' : 'why act now? what would trigger a sell?'} disabled={sending} />
        <button className="btn" onClick={send} disabled={sending || !input.trim()}>Send</button>
      </div>
    </div>
  );
}

// ── Primary action logic ──

function computePrimary({ cfg, hasAnyTrade, isPending, lc, busy }: {
  cfg: { mode: 'lump' | 'dca' | 'dca_monthly'; total_deposit_usd: number; dca?: { amount_usd: number } };
  hasAnyTrade: boolean;
  isPending: boolean;
  lc: Status['latest_council'];
  busy: string | null;
}): { label: string; sub: string; onClick: (() => void) | null; disabled: boolean; busyKey: string } {
  if (cfg.mode === 'lump' && !hasAnyTrade) {
    return {
      label: 'Allocate $' + cfg.total_deposit_usd + ' now',
      sub: 'Splits across HODL · REALIZE · TRADE per your strategy',
      onClick: () => fetch('/api/allocate', { method: 'POST' }),
      disabled: !!busy,
      busyKey: 'allocate',
    };
  }
  if (isPending && lc) {
    return {
      label: `Accept: ${lc.payload.risk.action.toUpperCase()} ${lc.payload.risk.size_pct}% of ${lc.payload.risk.sleeve.toUpperCase()}`,
      sub: lc.payload.risk.rationale,
      onClick: () => fetch('/api/council/accept', { method: 'POST' }),
      disabled: !!busy,
      busyKey: 'accept',
    };
  }
  if (cfg.mode === 'dca_monthly') {
    return {
      label: 'Buy $' + (cfg.dca?.amount_usd.toFixed(2) ?? '0') + ' (this month)',
      sub: "Run this month's buy now — same monthly split.",
      onClick: () => fetch('/api/dca', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ amount: cfg.dca?.amount_usd }) }),
      disabled: !!busy,
      busyKey: 'dca',
    };
  }
  if (cfg.mode === 'dca') {
    return {
      label: 'Buy $' + (cfg.dca?.amount_usd.toFixed(2) ?? '0') + ' now',
      sub: 'Run today\'s DCA early — same split, just now',
      onClick: () => fetch('/api/dca', { method: 'POST' }),
      disabled: !!busy,
      busyKey: 'dca',
    };
  }
  return { label: 'All set · analysts watching', sub: 'No action needed right now. Auto-refresh runs every 90s.', onClick: null, disabled: true, busyKey: '' };
}

// ── Formatters ──

function fmtPrice(n: number | null): string { if (n == null) return '—'; if (n >= 1) return n.toFixed(2); if (n >= 0.01) return n.toFixed(4); return n.toFixed(6); }
function fmtNum(n: number, dp: number): string { return n.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
function fmtSigned(n: number | null): string { if (n == null) return '—'; const s = n > 0 ? '+' : ''; return s + n.toFixed(2); }
function fmtSigned2(n: number): string { const s = n > 0 ? '+' : ''; return s + n.toFixed(2); }
function fmtSignedPct(n: number): string { const s = n > 0 ? '+' : ''; return s + n.toFixed(2) + '%'; }
function fmtUsdShort(n: number): string { if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'; if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'; return n.toFixed(0); }
function fmtUnits(n: number): string { if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'; if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'; return n.toFixed(0); }
function relTime(ts: string): string { try { const s = (Date.now() - new Date(ts).getTime()) / 1000; return relSecs(s); } catch { return '—'; } }
function relSecs(s: number): string { if (s < 60) return Math.max(1, Math.round(s)) + 's ago'; if (s < 3600) return Math.round(s / 60) + 'm ago'; if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago'; }
function sinceSecs(iso: string): number { try { return (Date.now() - new Date(iso).getTime()) / 1000; } catch { return Infinity; } }
function macroColor(n: number | null): string { if (n == null) return 'muted'; return n >= 0 ? 'pos' : 'neg'; }
function sleevePurpose(s: string): string {
  if (s === 'hodl') return '· locked 5y';
  if (s === 'realize') return '· sells on +35% pumps';
  if (s === 'hedge') return '· short on Kraken Futures (defensive)';
  return '· swing trades';
}
