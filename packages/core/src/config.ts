import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MarketMindConfig, StrategyId, DayOfWeek, AllocationMode } from './sleeve.js';
import { STRATEGIES } from './strategies.js';

export const DEFAULT_CONFIG_DIR = '.marketmind';
export const CONFIG_FILE = 'config.json';
export const LEDGER_FILE = 'ledger.jsonl';

export function configPath(cwd: string = process.cwd()): string {
  return join(cwd, DEFAULT_CONFIG_DIR, CONFIG_FILE);
}

export function ledgerPath(cwd: string = process.cwd()): string {
  return join(cwd, DEFAULT_CONFIG_DIR, LEDGER_FILE);
}

export async function loadConfig(cwd: string = process.cwd()): Promise<MarketMindConfig | null> {
  const p = configPath(cwd);
  if (!existsSync(p)) return null;
  const raw = await readFile(p, 'utf8');
  return JSON.parse(raw) as MarketMindConfig;
}

export async function saveConfig(config: MarketMindConfig, cwd: string = process.cwd()): Promise<void> {
  const p = configPath(cwd);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

export type InitOpts = {
  strategy: StrategyId;
  total_deposit_usd: number;
  mode: AllocationMode;
  // DCA-only:
  amount_usd?: number;
  // Weekly DCA:
  buys_per_week?: 1 | 2 | 3;
  days_of_week?: DayOfWeek[];
  // Monthly DCA:
  day_of_month?: number;          // 1..28
};

export function buildConfig(opts: InitOpts): MarketMindConfig {
  if (!STRATEGIES[opts.strategy]) {
    throw new Error(`Unknown strategy: ${opts.strategy}`);
  }
  if (opts.mode === 'dca') {
    if (!opts.amount_usd || !opts.buys_per_week) {
      throw new Error('DCA mode requires amount_usd and buys_per_week');
    }
    const days = (opts.days_of_week && opts.days_of_week.length === opts.buys_per_week)
      ? opts.days_of_week
      : defaultDays(opts.buys_per_week);
    return {
      strategy: opts.strategy,
      mode: 'dca',
      total_deposit_usd: opts.total_deposit_usd,
      dca: {
        amount_usd: opts.amount_usd,
        buys_per_week: opts.buys_per_week,
        days_of_week: days,
      },
      created_at: new Date().toISOString(),
    };
  }
  if (opts.mode === 'dca_monthly') {
    if (!opts.amount_usd) throw new Error('Monthly DCA requires amount_usd');
    const day = clampDayOfMonth(opts.day_of_month ?? 1);
    return {
      strategy: opts.strategy,
      mode: 'dca_monthly',
      total_deposit_usd: opts.total_deposit_usd,
      dca: {
        amount_usd: opts.amount_usd,
        day_of_month: day,
      },
      created_at: new Date().toISOString(),
    };
  }
  return {
    strategy: opts.strategy,
    mode: 'lump',
    total_deposit_usd: opts.total_deposit_usd,
    created_at: new Date().toISOString(),
  };
}

// Smart defaults if user doesn't pick: spread evenly, biased toward Sunday
// (historical low-volume day for $DOG).
function defaultDays(n: 1 | 2 | 3): DayOfWeek[] {
  if (n === 1) return ['sun'];
  if (n === 2) return ['sun', 'wed'];
  return ['sun', 'tue', 'fri'];
}

function clampDayOfMonth(d: number): number {
  if (!Number.isFinite(d)) return 1;
  return Math.max(1, Math.min(28, Math.floor(d)));
}
