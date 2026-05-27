import { useEffect, useMemo, useState } from 'react';

type Strategy = {
  id: 'diamond_paws' | 'top_dog' | 'alpha_hunter';
  name: string;
  tagline: string;
  summary: string;
  risk_tier: 'low' | 'medium' | 'high';
  playbook: {
    goal: string;
    best_for: string;
    accumulation: string;
    profit_taking: string;
    active_trade: string;
    hedge: string;
    guardrails: string[];
  };
  allocation: { hodl: number; realize: number; trade: number; hedge?: number };
  realize_trigger_pct: number;
  council_cadence_per_day: number;
  min_lump_usd: number;
  min_weekly_dca_1: number;
  min_weekly_dca_2: number;
  min_weekly_dca_3: number;
  min_monthly_dca: number;
  hedge_enabled: boolean;
  hedge_trigger_pct: number;
  hedge_size_pct_of_hodl: number;
  hedge_close_pct: number;
  hedge_stop_pct: number;
};
type Mode = 'lump' | 'dca' | 'dca_monthly';

const ICONS: Record<string, string> = { diamond_paws: '💎', top_dog: '🐕', alpha_hunter: '🎯' };
const DAYS = [
  { id: 'sun', label: 'Sun' },
  { id: 'mon', label: 'Mon' },
  { id: 'tue', label: 'Tue' },
  { id: 'wed', label: 'Wed' },
  { id: 'thu', label: 'Thu' },
  { id: 'fri', label: 'Fri' },
  { id: 'sat', label: 'Sat' },
];

const DEFAULT_DAYS: Record<1 | 2 | 3, string[]> = {
  1: ['sun'],
  2: ['sun', 'wed'],
  3: ['sun', 'tue', 'fri'],
};

export function Onboarding({ onDone }: { onDone: () => void }) {
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [strategy, setStrategy] = useState<Strategy['id']>('top_dog');
  const [deposit, setDeposit] = useState<number>(100);
  const [mode, setMode] = useState<Mode>('dca_monthly');
  const [buys, setBuys] = useState<1 | 2 | 3>(1);
  const [days, setDays] = useState<string[]>(DEFAULT_DAYS[1]);
  const [dayOfMonth, setDayOfMonth] = useState<number>(1);
  const [l1Inventory, setL1Inventory] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/strategies').then((r) => r.json()).then((j) => setStrategies(j.strategies));
  }, []);

  // Whenever buys changes, reset selection to the smart default
  useEffect(() => {
    setDays(DEFAULT_DAYS[buys]);
  }, [buys]);

  const preset = strategies.find((s) => s.id === strategy);
  const minLump = preset?.min_lump_usd ?? 0;
  const minWeekly = preset ? (buys === 1 ? preset.min_weekly_dca_1 : buys === 2 ? preset.min_weekly_dca_2 : preset.min_weekly_dca_3) : 0;
  const minMonthly = preset?.min_monthly_dca ?? 0;
  const valid = useMemo(() => {
    if (mode === 'lump') return deposit >= minLump;
    if (mode === 'dca_monthly') return deposit >= minMonthly && dayOfMonth >= 1 && dayOfMonth <= 28;
    return deposit >= minWeekly && days.length === buys && new Set(days).size === days.length;
  }, [mode, deposit, minLump, minWeekly, minMonthly, days, buys, dayOfMonth]);

  // Per-buy amount inferred from deposit ÷ (buys × 4 weeks), but never below the strategy minimum
  const dcaAmount = mode === 'dca' && preset
    ? Math.max(Math.ceil(minWeekly / buys), Math.ceil(deposit / (buys * 4)))
    : 0;

  function toggleDay(d: string) {
    setDays((prev) => {
      if (prev.includes(d)) return prev.filter((x) => x !== d);
      if (prev.length >= buys) return prev; // cap
      return [...prev, d];
    });
  }

  async function submit() {
    setBusy(true); setErr(null);
    try {
      const body: Record<string, unknown> = { strategy, total_deposit_usd: deposit, mode };
      if (mode === 'dca') {
        body.amount_usd = dcaAmount;
        body.buys_per_week = buys;
        body.days_of_week = days;
      } else if (mode === 'dca_monthly') {
        body.amount_usd = deposit;        // monthly = full deposit each month
        body.day_of_month = dayOfMonth;
      }
      if (l1Inventory > 0) body.l1_inventory_dog = l1Inventory;
      const r = await fetch('/api/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'init failed');
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="onboarding">
      <h1>Welcome to DOG MarketMind</h1>
      <p className="lead">Your $DOG autopilot. Pick a profile, set how much, choose when to buy. Three AI analysts watch the market and tell you when to act.</p>

      <section>
        <div className="step-num">① Profile</div>
        <div className="strategy-cards">
          {strategies.map((s) => (
            <button key={s.id} type="button" className={'strategy-card' + (strategy === s.id ? ' selected' : '')} onClick={() => setStrategy(s.id)}>
              <div className="strat-head">{ICONS[s.id]} <b>{s.name.toUpperCase()}</b></div>
              <div className="strat-tag">{s.tagline}</div>
              <div className="strat-summary">{s.summary}</div>
              <div className="strat-meta">
                <span>{riskLabel(s.risk_tier)}</span>
                <span>{cadenceLabel(s.council_cadence_per_day)}</span>
              </div>
              <div className="strat-alloc">
                <Bar pct={s.allocation.hodl} label="HODL 5y" />
                <Bar pct={s.allocation.realize} label="REALIZE" />
                <Bar pct={s.allocation.trade} label="TRADE" />
              </div>
              <div className="strat-foot">
                Sells {Math.round(s.allocation.realize * 100)}% on +{s.realize_trigger_pct}% pumps · min ${s.min_lump_usd}
              </div>
            </button>
          ))}
        </div>
        {preset && (
          <div className="strategy-detail">
            <div className="detail-head">
              <span>Selected playbook</span>
              <b>{preset.name}: {preset.playbook.goal}</b>
            </div>
            <div className="detail-grid">
              <div><span>Best for</span><b>{preset.playbook.best_for}</b></div>
              <div><span>Accumulate</span>{preset.playbook.accumulation}</div>
              <div><span>Profit</span>{preset.playbook.profit_taking}</div>
              <div><span>Trade</span>{preset.playbook.active_trade}</div>
              <div><span>Hedge</span>{preset.playbook.hedge}</div>
              <div><span>Guardrail</span>{preset.playbook.guardrails[0]}</div>
            </div>
          </div>
        )}
      </section>

      <section>
        <div className="step-num">② How much</div>
        <div className="row">
          <label>Total deposit (USD)</label>
          <input type="number" min={1} value={deposit} onChange={(e) => setDeposit(Number(e.target.value) || 0)} />
        </div>
      </section>

      <section>
        <div className="step-num">③ How to buy</div>
        <div className="mode-toggle three-cols">
          <button type="button" className={'btn' + (mode === 'lump' ? ' selected' : '')} onClick={() => setMode('lump')}>
            🎯 All at once<small>One buy, split across the sleeves</small>
          </button>
          <button type="button" className={'btn' + (mode === 'dca_monthly' ? ' selected' : '')} onClick={() => setMode('dca_monthly')}>
            📅 Monthly<small>1 buy per month on a fixed day</small>
          </button>
          <button type="button" className={'btn' + (mode === 'dca' ? ' selected' : '')} onClick={() => setMode('dca')}>
            🧊 Weekly<small>1, 2, or 3 buys per week</small>
          </button>
        </div>

        {mode === 'dca_monthly' && (
          <div className="dca-detail">
            <div className="row">
              <label>Day of month</label>
              <input
                type="number"
                min={1}
                max={28}
                value={dayOfMonth}
                onChange={(e) => setDayOfMonth(Math.max(1, Math.min(28, Number(e.target.value) || 1)))}
              />
            </div>
            <div className="row hint">
              Each month on day {dayOfMonth}: <b>${deposit.toFixed(2)}</b> split across HODL/REALIZE/TRADE per your strategy. Min for {preset?.name}: <b>${minMonthly}</b>.
            </div>
          </div>
        )}

        {mode === 'dca' && (
          <div className="dca-detail">
            <div className="row">
              <label>How many times per week</label>
              <div className="seg">
                {[1, 2, 3].map((n) => (
                  <button key={n} type="button" className={'seg-btn' + (buys === n ? ' selected' : '')} onClick={() => setBuys(n as 1|2|3)}>{n}×</button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>Pick {buys} {buys === 1 ? 'day' : 'days'}</label>
              <div className="day-chips">
                {DAYS.map((d) => {
                  const selected = days.includes(d.id);
                  const disabled = !selected && days.length >= buys;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className={'chip' + (selected ? ' selected' : '') + (disabled ? ' disabled' : '')}
                      onClick={() => toggleDay(d.id)}
                      disabled={disabled}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="row hint">
              Each buy ≈ <b>${dcaAmount.toFixed(2)}</b>. Total in 4 weeks ≈ ${(dcaAmount * buys * 4).toFixed(0)}.
            </div>
          </div>
        )}
      </section>

      <section>
        <div className="step-num">④ (Optional) DOG on Bitcoin L1</div>
        <div className="row">
          <label>L1 inventory (DOG)</label>
          <input
            type="number"
            min={0}
            step={1000}
            value={l1Inventory}
            onChange={(e) => setL1Inventory(Math.max(0, Number(e.target.value) || 0))}
            placeholder="0 — skip if you don't have any"
          />
        </div>
        <div className="row hint">
          If you hold $DOG on Bitcoin L1 (in Xverse / via swap.dogofbitcoin.com), enter the amount so MarketMind can surface inventory-based arbitrage opportunities between Kraken (CEX) and the L1 DEX — no bridge needed.
        </div>
      </section>

      {!valid && preset && (
        <div className="warn">
          {mode === 'lump'
            ? `Min lump for ${preset.name} is $${minLump}. Raise deposit or try ALPHA HUNTER (min $${strategies.find(s=>s.id==='alpha_hunter')?.min_lump_usd}).`
            : mode === 'dca_monthly'
              ? `Min monthly for ${preset.name} is $${minMonthly}. Raise deposit or try ALPHA HUNTER (min $${strategies.find(s=>s.id==='alpha_hunter')?.min_monthly_dca}).`
              : days.length !== buys
                ? `Pick ${buys} day${buys === 1 ? '' : 's'} (you picked ${days.length}).`
                : `Min weekly DCA for ${preset.name} × ${buys}/wk is $${minWeekly}. Raise deposit or drop buys/wk.`}
        </div>
      )}
      {err && <div className="warn">{err}</div>}

      <div className="cta">
        <button className="btn btn-primary" disabled={!valid || busy} onClick={submit}>
          {busy ? 'Saving…' : (mode === 'lump' ? 'Save plan & continue' : 'Save plan')}
        </button>
      </div>
    </div>
  );
}

function Bar({ pct, label }: { pct: number; label: string }) {
  return (
    <div className="alloc-row">
      <span className="alloc-label">{label}</span>
      <span className="alloc-bar"><span style={{ width: (pct * 100) + '%' }} /></span>
      <span className="alloc-pct">{Math.round(pct * 100)}%</span>
    </div>
  );
}

function riskLabel(tier: Strategy['risk_tier']): string {
  if (tier === 'low') return 'Low churn';
  if (tier === 'medium') return 'Balanced';
  return 'Active';
}

function cadenceLabel(cadencePerDay: number): string {
  return cadencePerDay === 24 ? 'Hourly council' : `${cadencePerDay}x/day council`;
}
