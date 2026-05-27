import { appendFile, readFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG_DIR } from './config.js';

// councils.jsonl — append-only history of every council decision (pending + executed)
const COUNCILS_FILE = 'councils.jsonl';

export function councilsPath(cwd: string = process.cwd()): string {
  return join(cwd, DEFAULT_CONFIG_DIR, COUNCILS_FILE);
}

// Stored shape is intentionally loose so the persistence layer doesn't need to
// know the full DogCouncilDecision type (which lives in @marketmind/agents).
export type StoredCouncil = {
  council_id: string;
  ts: string;
  status: 'pending' | 'accepted' | 'rejected' | 'executed';
  // The full DogCouncilDecision JSON, opaque to core.
  payload: unknown;
};

export async function appendCouncil(c: StoredCouncil, cwd: string = process.cwd()): Promise<void> {
  const p = councilsPath(cwd);
  await mkdir(dirname(p), { recursive: true });
  await appendFile(p, JSON.stringify(c) + '\n', 'utf8');
}

export async function readCouncils(cwd: string = process.cwd()): Promise<StoredCouncil[]> {
  const p = councilsPath(cwd);
  if (!existsSync(p)) return [];
  const raw = await readFile(p, 'utf8');
  return raw
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as StoredCouncil);
}

export async function latestCouncil(cwd: string = process.cwd()): Promise<StoredCouncil | null> {
  const all = await readCouncils(cwd);
  return all.length ? all[all.length - 1] ?? null : null;
}

// Wipe the whole .marketmind/ directory. Caller is responsible for confirming.
export async function wipeAll(cwd: string = process.cwd()): Promise<void> {
  const dir = join(cwd, DEFAULT_CONFIG_DIR);
  if (existsSync(dir)) {
    await rm(dir, { recursive: true, force: true });
  }
}
