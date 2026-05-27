import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG_DIR } from './config.js';
import type { ArbCycle } from './arb.js';

const ARBS_FILE = 'arbs.jsonl';

export function arbsPath(cwd: string = process.cwd()): string {
  return join(cwd, DEFAULT_CONFIG_DIR, ARBS_FILE);
}

export async function appendArb(cycle: ArbCycle, cwd: string = process.cwd()): Promise<void> {
  const p = arbsPath(cwd);
  await mkdir(dirname(p), { recursive: true });
  await appendFile(p, JSON.stringify(cycle) + '\n', 'utf8');
}

export async function readArbs(cwd: string = process.cwd()): Promise<ArbCycle[]> {
  const p = arbsPath(cwd);
  if (!existsSync(p)) return [];
  const raw = await readFile(p, 'utf8');
  return raw.split('\n').filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as ArbCycle);
}

export async function arbPnlSummary(cwd: string = process.cwd()): Promise<{ cycles: number; total_profit_usd: number }> {
  const all = await readArbs(cwd);
  const total = all.reduce((s, c) => s + (c.realized_profit_usd || 0), 0);
  return { cycles: all.length, total_profit_usd: Math.round(total * 100) / 100 };
}
