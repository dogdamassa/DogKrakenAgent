import type { Command } from 'commander';
import {
  loadConfig,
  STRATEGIES,
  readLedger,
  snapshot,
  SLEEVES,
  DogDataClient,
  type SleeveName,
} from '@marketmind/core';

export function registerStatus(program: Command): void {
  program
    .command('status')
    .description('Show sleeves + PnL + DCA plan + day-of-week reminder')
    .action(async () => {
      const config = await loadConfig();
      if (!config) {
        console.error('  ✖ no config — run `marketmind init` first.');
        process.exit(1);
      }
      const preset = STRATEGIES[config.strategy];
      const dogdata = new DogDataClient();
      const price = await getPrice(dogdata);
      const entries = await readLedger();
      const snap = snapshot(entries, price ?? 0, new Date().toISOString());

      console.log('');
      console.log('  MarketMind · ' + preset.name + '   $DOG $' + (price ?? 0).toFixed(6) + (price ? '' : '  (price unavailable)'));
      console.log('  ' + '─'.repeat(74));
      if (config.mode === 'dca' && config.dca?.days_of_week && config.dca.buys_per_week) {
        const daysLabel = config.dca.days_of_week.map((d) => d.toUpperCase()).join(', ');
        console.log('  DCA plan:  $' + config.dca.amount_usd.toFixed(2) + ' × ' + config.dca.buys_per_week + '/week  on ' + daysLabel + '   (= $' + (config.dca.amount_usd * config.dca.buys_per_week).toFixed(2) + '/wk)');
      } else if (config.mode === 'dca_monthly' && config.dca?.day_of_month) {
        console.log('  DCA plan:  $' + config.dca.amount_usd.toFixed(2) + '/month  on day ' + config.dca.day_of_month);
      } else {
        console.log('  Plan:      LUMP SUM   total deposit $' + config.total_deposit_usd);
      }
      console.log('');
      console.log('  Sleeve     DOG          Cost($)     Mark($)     Unreal($)   Realized($)');
      console.log('  ' + '─'.repeat(74));
      for (const sl of SLEEVES) {
        const b = snap.sleeves[sl];
        console.log(
          '  ' + label(sl).padEnd(10) +
          fmt(b.dog, 6).padStart(11) +
          fmt(b.cost_basis_usd, 2).padStart(12) +
          fmt(b.mark_value, 2).padStart(12) +
          fmtSigned(b.unrealized_pnl).padStart(12) +
          fmtSigned(b.realized_pnl).padStart(13),
        );
      }
      console.log('  ' + '─'.repeat(74));
      console.log(
        '  ' + 'TOTAL'.padEnd(10) +
        fmt(snap.total_dog, 6).padStart(11) +
        fmt(snap.total_cost_basis, 2).padStart(12) +
        fmt(snap.total_mark, 2).padStart(12) +
        fmtSigned(snap.total_unrealized).padStart(12) +
        fmtSigned(snap.total_realized).padStart(13),
      );
      console.log('');
      console.log('  PnL: ' + fmtSigned(snap.total_unrealized + snap.total_realized) + '   (' + fmtSignedPct(snap.total_pnl_pct) + ')');
      if (config.mode === 'dca' && config.dca?.days_of_week) {
        console.log('  Next DCA reminder: ' + nextDcaHint(config.dca.days_of_week));
      } else if (config.mode === 'dca_monthly' && config.dca?.day_of_month) {
        console.log('  Next DCA reminder: day ' + config.dca.day_of_month + ' of every month');
      }
      console.log('');
    });
}

function label(s: SleeveName): string {
  return s.toUpperCase();
}

function fmt(n: number, dp: number): string {
  return n.toFixed(dp);
}

function fmtSigned(n: number): string {
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2);
}

function fmtSignedPct(n: number): string {
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

async function getPrice(dd: DogDataClient): Promise<number | null> {
  try {
    const k = await dd.getKrakenPrice();
    if (k && k.priceUSD > 0) return k.priceUSD;
  } catch { /* fall through */ }
  try {
    const prices = await dd.getPrices();
    const first = prices.find((p) => p.priceUSD > 0);
    if (first) return first.priceUSD;
  } catch { /* fall through */ }
  return null;
}

const DAY_LABEL: Record<string, string> = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

function nextDcaHint(days: string[]): string {
  if (!days.length) return '(no days configured)';
  const today = new Date().getUTCDay();
  const order = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  let best: { day: string; diff: number } | null = null;
  for (const day of days) {
    const wanted = order.indexOf(day);
    if (wanted < 0) continue;
    const diff = (wanted - today + 7) % 7;
    if (!best || diff < best.diff) best = { day, diff };
  }
  if (!best) return days.join(', ');
  if (best.diff === 0) return 'today (' + DAY_LABEL[best.day] + ') — run `marketmind dca`';
  return DAY_LABEL[best.day] + ' (in ' + best.diff + ' day' + (best.diff === 1 ? '' : 's') + ')';
}
