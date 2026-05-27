#!/usr/bin/env node
import 'dotenv/config';
import { Command } from 'commander';
import { registerInit } from './commands/init.js';
import { registerStrategy } from './commands/strategy.js';
import { registerDca } from './commands/dca.js';
import { registerAllocate } from './commands/allocate.js';
import { registerCouncil } from './commands/council.js';
import { registerStatus } from './commands/status.js';
import { registerReset } from './commands/reset.js';
import { registerHistory } from './commands/history.js';
import { registerChat } from './commands/chat.js';
import { registerServe } from './commands/serve.js';

const program = new Command();

program
  .name('marketmind')
  .description('DogKrakenAgent — DOG strategy dashboard with multi-agent council on Kraken CLI paper trading')
  .version('0.0.1');

registerInit(program);
registerStrategy(program);
registerDca(program);
registerAllocate(program);
registerCouncil(program);
registerStatus(program);
registerReset(program);
registerHistory(program);
registerChat(program);
registerServe(program);

program.parseAsync(process.argv).catch((err) => {
  console.error('\n  ✖', (err as Error).message);
  process.exit(1);
});
