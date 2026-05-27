// Dip-buy DCA program — activated by the user when they top up funds choosing
// "DCA" instead of "Lump now". Concept:
//
//   $X budget split into N chunks (1, 2, or 3).
//   Each chunk fires automatically when DOG drops >= drop_trigger_pct (default
//   5%) from a reference price. Reference resets to the price at each fire.
//   Cooldown of 24h between fires.
//   Whole program expires after 30 days (any unfired chunks are discarded).
//
// Storage: a single JSON file at .marketmind/programs.json (array of programs).
// Small file, cheap to read/write on every fire check.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG_DIR } from './config.js';

export type DcaProgramStatus = 'active' | 'completed' | 'expired';

export type DcaProgramFire = {
  ts: string;
  price_usd: number;
  ledger_ref: string;       // ref id linking to ledger entries
};

export type DcaProgram = {
  id: string;
  amount_usd: number;       // total budget
  splits: number;           // 1, 2, or 3
  per_buy_usd: number;      // amount_usd / splits
  splits_remaining: number;
  drop_trigger_pct: number; // default 5
  ref_price_usd: number;    // last reference price (initial = price at creation)
  created_at: string;
  expires_at: string;       // created_at + 30 days
  last_fire_at: string | null;
  fires: DcaProgramFire[];
  status: DcaProgramStatus;
};

const FILE = 'programs.json';
const COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function programsPath(cwd: string = process.cwd()): string {
  return join(cwd, DEFAULT_CONFIG_DIR, FILE);
}

export async function readPrograms(cwd: string = process.cwd()): Promise<DcaProgram[]> {
  const p = programsPath(cwd);
  if (!existsSync(p)) return [];
  try {
    const raw = await readFile(p, 'utf8');
    return JSON.parse(raw) as DcaProgram[];
  } catch {
    return [];
  }
}

export async function writePrograms(programs: DcaProgram[], cwd: string = process.cwd()): Promise<void> {
  const p = programsPath(cwd);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(programs, null, 2) + '\n', 'utf8');
}

export type CreateProgramOpts = {
  amount_usd: number;
  splits: 1 | 2 | 3;
  drop_trigger_pct?: number;
  initial_ref_price_usd: number;
  ttl_days?: number;
};

export function createProgram(opts: CreateProgramOpts, idGen: () => string): DcaProgram {
  const created = new Date();
  const expires = new Date(created.getTime() + (opts.ttl_days ?? 30) * 86400 * 1000);
  return {
    id: idGen(),
    amount_usd: round2(opts.amount_usd),
    splits: opts.splits,
    per_buy_usd: round2(opts.amount_usd / opts.splits),
    splits_remaining: opts.splits,
    drop_trigger_pct: opts.drop_trigger_pct ?? 5,
    ref_price_usd: opts.initial_ref_price_usd,
    created_at: created.toISOString(),
    expires_at: expires.toISOString(),
    last_fire_at: null,
    fires: [],
    status: 'active',
  };
}

// Should this program fire a buy NOW?
//   - active + not expired + has chunks remaining
//   - 24h cooldown since last fire
//   - current price <= ref × (1 − drop_trigger_pct/100)
export function shouldFire(program: DcaProgram, currentPrice: number, nowIso: string = new Date().toISOString()): boolean {
  if (program.status !== 'active') return false;
  if (program.splits_remaining <= 0) return false;
  const now = new Date(nowIso).getTime();
  if (now >= new Date(program.expires_at).getTime()) return false;
  if (program.last_fire_at) {
    const since = now - new Date(program.last_fire_at).getTime();
    if (since < COOLDOWN_MS) return false;
  }
  const trigger = program.ref_price_usd * (1 - program.drop_trigger_pct / 100);
  return currentPrice <= trigger;
}

// Apply a fire event (caller has just executed the buy). Updates the program
// in place: appends fire record, decrements remaining, resets ref price, sets
// status to 'completed' when all chunks fired.
export function applyFire(program: DcaProgram, currentPrice: number, ledgerRef: string, nowIso: string = new Date().toISOString()): void {
  program.fires.push({ ts: nowIso, price_usd: currentPrice, ledger_ref: ledgerRef });
  program.splits_remaining -= 1;
  program.ref_price_usd = currentPrice;
  program.last_fire_at = nowIso;
  if (program.splits_remaining <= 0) program.status = 'completed';
}

// Expire any programs past their TTL (no firing needed). Returns whether
// anything changed.
export function expireOldPrograms(programs: DcaProgram[], nowIso: string = new Date().toISOString()): boolean {
  let changed = false;
  const now = new Date(nowIso).getTime();
  for (const p of programs) {
    if (p.status === 'active' && now >= new Date(p.expires_at).getTime()) {
      p.status = 'expired';
      changed = true;
    }
  }
  return changed;
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
