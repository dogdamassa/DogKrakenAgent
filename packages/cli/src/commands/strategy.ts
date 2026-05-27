import type { Command } from 'commander';
import { listStrategies, minViableWeeklyDCA, type StrategyPreset } from '@marketmind/core';

export function registerStrategy(program: Command): void {
  program
    .command('strategy')
    .description('Show the 3 strategy presets and the minimum DCA each requires')
    .option('--buys <n>', 'buys per week to compute min DCA for', '1')
    .action((opts: { buys: string }) => {
      const buys = clampBuys(Number(opts.buys));
      printStrategyTable(buys);
    });
}

export function printStrategyTable(buysPerWeek: number): void {
  const order: StrategyPreset[] = listStrategies();
  console.log('');
  console.log('  MarketMind — strategy playbooks (computed for ' + buysPerWeek + '×/week DCA)');
  console.log('  ' + '─'.repeat(88));
  for (const s of order) {
    const a = s.allocation;
    const minWk = minViableWeeklyDCA(s, buysPerWeek);
    console.log('');
    console.log('  ' + iconFor(s.id) + '  ' + s.name.toUpperCase().padEnd(16) + s.tagline);
    console.log('     ' + s.summary);
    console.log('     Fit: ' + s.playbook.best_for + '  ·  Risk: ' + riskLabel(s));
    console.log('     HODL    ' + bar(a.hodl) + '  ' + pct(a.hodl).padStart(4));
    console.log('     REALIZE ' + bar(a.realize) + '  ' + pct(a.realize).padStart(4));
    console.log('     TRADE   ' + bar(a.trade) + '  ' + pct(a.trade).padStart(4));
    console.log('     Realize @ +' + s.realize_trigger_pct + '%   ·   Hedge @ HODL +' + s.hedge_trigger_pct + '%   ·   Council ' + cadenceLabel(s));
    console.log('     Guardrail: ' + s.playbook.guardrails[0] + '  ·   Min DCA $' + minWk + '/wk');
  }
  console.log('');
  console.log('  Tip: small budget? Pick ALPHA HUNTER. Big budget? DIAMOND PAWS shines.');
  console.log('');
}

function iconFor(id: string): string {
  if (id === 'diamond_paws') return '💎';
  if (id === 'top_dog') return '🐕';
  return '🎯';
}

function bar(pct: number): string {
  const filled = Math.round(pct * 14);
  return '█'.repeat(filled) + '░'.repeat(14 - filled);
}

function pct(n: number): string {
  return Math.round(n * 100) + '%';
}

function riskLabel(strategy: StrategyPreset): string {
  if (strategy.risk_tier === 'low') return 'low churn';
  if (strategy.risk_tier === 'medium') return 'balanced';
  return 'active';
}

function cadenceLabel(strategy: StrategyPreset): string {
  return strategy.council_cadence_per_day === 24
    ? 'hourly'
    : strategy.council_cadence_per_day + '×/day';
}

function clampBuys(n: number): number {
  if (!Number.isFinite(n) || n < 1) return 1;
  if (n > 3) return 3;
  return Math.floor(n);
}
