import type { Command } from 'commander';
import { startServer } from '@marketmind/server';

export function registerServe(program: Command): void {
  program
    .command('serve')
    .description('Start the dashboard + API server (default port 7777)')
    .option('-p, --port <port>', 'port to listen on', '7777')
    .action(async (opts: { port: string }) => {
      const port = Number(opts.port) || 7777;
      await startServer({ port });
      // keep process alive until ctrl+c
      process.stdin.resume();
    });
}
