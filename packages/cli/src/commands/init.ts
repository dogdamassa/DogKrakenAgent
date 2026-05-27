import type { Command } from 'commander';
import {
  buildConfig,
  saveConfig,
  loadConfig,
  STRATEGIES,
  minViableWeeklyDCA,
  minViableLumpSum,
  splitDCA,
  violatesMinOrder,
  type StrategyId,
  type DayOfWeek,
  type AllocationMode,
} from '@marketmind/core';

const VALID_DAYS: DayOfWeek[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function registerInit(program: Command): void {
  program
    .command('init')
    .description('Save your strategy + allocation plan to .marketmind/config.json')
    .requiredOption('--strategy <id>', 'diamond_paws | top_dog | alpha_hunter')
    .requiredOption('--deposit <usd>', 'total USD you are committing (lump sum or full DCA budget)')
    .option('--mode <mode>', 'lump | dca', 'dca')
    .option('--amount <usd>', 'DCA: USD per individual buy (defaults to deposit / buys / 4 weeks for dca)')
    .option('--buys <n>', 'DCA: buys per week (1, 2, or 3)', '1')
    .option('--days <days>', 'DCA: comma-separated days (e.g. "sun" or "sun,wed" or "sun,tue,fri")', '')
    .option('--force', 'overwrite existing config', false)
    .action(async (opts: { strategy: string; deposit: string; mode: string; amount?: string; buys: string; days: string; force: boolean }) => {
      const existing = await loadConfig();
      if (existing && !opts.force) {
        console.error('  ✖ config already exists at .marketmind/config.json — pass --force to overwrite');
        process.exit(1);
      }

      const strategyId = opts.strategy as StrategyId;
      if (!STRATEGIES[strategyId]) {
        console.error('  ✖ unknown strategy "' + opts.strategy + '"  — pick: diamond_paws | top_dog | alpha_hunter');
        process.exit(1);
      }
      const preset = STRATEGIES[strategyId];

      const deposit = Number(opts.deposit);
      if (!Number.isFinite(deposit) || deposit <= 0) {
        console.error('  ✖ --deposit must be a positive number');
        process.exit(1);
      }
      const mode = opts.mode.toLowerCase() as AllocationMode;
      if (mode !== 'lump' && mode !== 'dca') {
        console.error('  ✖ --mode must be lump or dca');
        process.exit(1);
      }

      if (mode === 'lump') {
        const lumpMin = minViableLumpSum(preset);
        if (deposit < lumpMin) {
          console.error('  ✖ $' + deposit + ' lump is below ' + preset.name + ' minimum ($' + lumpMin + ').');
          console.error('    options: raise --deposit to $' + lumpMin + ', or switch to ALPHA_HUNTER (min $' + minViableLumpSum(STRATEGIES.alpha_hunter) + ').');
          process.exit(1);
        }
        const offenders = violatesMinOrder(preset, deposit);
        if (offenders.length) {
          console.error('  ✖ lump of $' + deposit + ' would push these sleeves below Kraken $5 min: ' + offenders.join(', '));
          process.exit(1);
        }
        const config = buildConfig({ strategy: strategyId, total_deposit_usd: deposit, mode: 'lump' });
        await saveConfig(config);
        const split = splitDCA(preset, deposit);
        console.log('');
        console.log('  ✓ saved .marketmind/config.json');
        console.log('');
        console.log('  Strategy:    ' + preset.name);
        console.log('  Mode:        LUMP SUM');
        console.log('  Deposit:     $' + deposit);
        console.log('  Allocation:  HODL $' + split.hodl + ' · REALIZE $' + split.realize + ' · TRADE $' + split.trade);
        console.log('');
        console.log('  Next step:   marketmind allocate    (places all 3 buys in one go)');
        console.log('');
        return;
      }

      // DCA mode
      const buys = Number(opts.buys);
      if (![1, 2, 3].includes(buys)) {
        console.error('  ✖ --buys must be 1, 2, or 3');
        process.exit(1);
      }
      const days = opts.days
        ? opts.days.split(',').map((d) => d.trim().toLowerCase() as DayOfWeek)
        : defaultDaysFor(buys as 1 | 2 | 3);
      if (days.length !== buys) {
        console.error('  ✖ --days must list exactly ' + buys + ' day(s) (got ' + days.length + ').');
        process.exit(1);
      }
      for (const d of days) {
        if (!VALID_DAYS.includes(d)) {
          console.error('  ✖ invalid day "' + d + '". Must be one of ' + VALID_DAYS.join(', '));
          process.exit(1);
        }
      }
      if (new Set(days).size !== days.length) {
        console.error('  ✖ --days must be unique (you repeated a day).');
        process.exit(1);
      }
      // Default per-buy amount: deposit / (buys * 4 weeks) so deposit lasts a month
      const amount = opts.amount ? Number(opts.amount) : Math.max(preset.min_kraken_order_usd / smallestPct(preset), deposit / (buys * 4));
      if (!Number.isFinite(amount) || amount <= 0) {
        console.error('  ✖ --amount must be a positive number');
        process.exit(1);
      }
      const weeklyMin = minViableWeeklyDCA(preset, buys);
      const weekly = amount * buys;
      if (weekly < weeklyMin) {
        console.error('  ✖ $' + weekly + '/week is below ' + preset.name + ' minimum ($' + weeklyMin + '/wk for ' + buys + '×).');
        console.error('    options: raise --amount to $' + Math.ceil(weeklyMin / buys) + ', drop --buys to 1, or switch to ALPHA_HUNTER.');
        process.exit(1);
      }
      const offenders = violatesMinOrder(preset, amount);
      if (offenders.length) {
        console.error('  ✖ each buy of $' + amount + ' would push these sleeves below Kraken $5 min: ' + offenders.join(', '));
        process.exit(1);
      }
      const config = buildConfig({
        strategy: strategyId,
        total_deposit_usd: deposit,
        mode: 'dca',
        amount_usd: amount,
        buys_per_week: buys as 1 | 2 | 3,
        days_of_week: days,
      });
      await saveConfig(config);
      const split = splitDCA(preset, amount);
      console.log('');
      console.log('  ✓ saved .marketmind/config.json');
      console.log('');
      console.log('  Strategy:   ' + preset.name);
      console.log('  Mode:       DCA');
      console.log('  Deposit:    $' + deposit + ' total');
      console.log('  DCA:        $' + amount.toFixed(2) + ' × ' + buys + '/week on ' + days.map((d) => d.toUpperCase()).join(', ') + '  (= $' + weekly.toFixed(2) + '/wk)');
      console.log('  Each buy:   HODL $' + split.hodl + ' · REALIZE $' + split.realize + ' · TRADE $' + split.trade);
      console.log('');
      console.log('  Next step:  marketmind dca');
      console.log('');
    });
}

function smallestPct(preset: { allocation: Record<string, number> }): number {
  return Math.min(...Object.values(preset.allocation));
}

function defaultDaysFor(n: 1 | 2 | 3): DayOfWeek[] {
  if (n === 1) return ['sun'];
  if (n === 2) return ['sun', 'wed'];
  return ['sun', 'tue', 'fri'];
}
