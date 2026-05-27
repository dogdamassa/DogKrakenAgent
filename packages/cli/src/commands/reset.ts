import type { Command } from 'commander';
import { wipeAll } from '@marketmind/core';

export function registerReset(program: Command): void {
  program
    .command('reset')
    .description('Wipe .marketmind/ (config + ledger + councils). Requires --confirm.')
    .option('--confirm', 'actually delete', false)
    .action(async (opts: { confirm: boolean }) => {
      if (!opts.confirm) {
        console.error('  ✖ refusing to wipe without --confirm');
        process.exit(1);
      }
      await wipeAll();
      console.log('');
      console.log('  ✓ cleared .marketmind/  — run `marketmind init` to start over.');
      console.log('');
    });
}
