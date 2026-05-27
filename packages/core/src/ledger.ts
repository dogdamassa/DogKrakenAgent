import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LedgerEntry } from './sleeve.js';
import { ledgerPath } from './config.js';

export async function appendLedger(entry: LedgerEntry, cwd: string = process.cwd()): Promise<void> {
  const p = ledgerPath(cwd);
  await mkdir(dirname(p), { recursive: true });
  await appendFile(p, JSON.stringify(entry) + '\n', 'utf8');
}

export async function appendMany(entries: LedgerEntry[], cwd: string = process.cwd()): Promise<void> {
  for (const e of entries) {
    await appendLedger(e, cwd);
  }
}

export async function readLedger(cwd: string = process.cwd()): Promise<LedgerEntry[]> {
  const p = ledgerPath(cwd);
  if (!existsSync(p)) return [];
  const raw = await readFile(p, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  return lines.map((l) => JSON.parse(l) as LedgerEntry);
}
