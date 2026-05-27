import type { Command } from 'commander';
import { readLedger, readCouncils, type LedgerEntry, type StoredCouncil } from '@marketmind/core';

type Row =
  | { kind: 'trade'; ts: string; entry: LedgerEntry }
  | { kind: 'council'; ts: string; council: StoredCouncil };

export function registerHistory(program: Command): void {
  program
    .command('history')
    .description('Show recent trades and council decisions, newest first')
    .option('-n, --limit <n>', 'how many rows', '20')
    .action(async (opts: { limit: string }) => {
      const limit = Math.max(1, Math.min(200, Number(opts.limit) || 20));
      const [entries, councils] = await Promise.all([readLedger(), readCouncils()]);

      const rows: Row[] = [
        ...entries.map((e) => ({ kind: 'trade' as const, ts: e.ts, entry: e })),
        ...councils.map((c) => ({ kind: 'council' as const, ts: c.ts, council: c })),
      ].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit);

      if (!rows.length) {
        console.log('');
        console.log('  (no history yet — run `marketmind dca` and `marketmind council`)');
        console.log('');
        return;
      }

      console.log('');
      console.log('  Recent activity  (newest first)');
      console.log('  ' + '─'.repeat(74));
      for (const r of rows) {
        const t = r.ts.slice(0, 19).replace('T', ' ');
        if (r.kind === 'trade') {
          const e = r.entry;
          const sim = e.source === 'simulated' ? ' [sim]' : '';
          console.log(
            '  ' + t + '  ' + e.type.padEnd(7) + ' ' + e.sleeve.padEnd(7) + ' ' +
            (e.side === 'buy' ? '+' : '-') + e.dog_qty.toFixed(2).padStart(12) + ' DOG  $' + e.usd_amount.toFixed(2).padStart(8) + sim,
          );
        } else {
          const c = r.council;
          const p = c.payload as { risk?: { action?: string; sleeve?: string; size_pct?: number; veto?: boolean } } | undefined;
          const risk = p?.risk;
          const veto = risk?.veto ? ' [VETO]' : '';
          console.log(
            '  ' + t + '  council ' + c.council_id + '  → ' + (risk?.action ?? '?').toUpperCase() +
            ' ' + (risk?.sleeve ?? '').toUpperCase() + ' @ ' + (risk?.size_pct ?? 0) + '%  [' + c.status + ']' + veto,
          );
        }
      }
      console.log('');
    });
}
