import type { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import {
  loadConfig,
  STRATEGIES,
  splitDCA,
  appendMany,
  readLedger,
  snapshot,
  KrakenBridge,
  KrakenExecutor,
  DogDataClient,
  type LedgerEntry,
  type SleeveName,
} from '@marketmind/core';

const SYMBOL = 'DOG/USD';

export function registerAllocate(program: Command): void {
  program
    .command('allocate')
    .description('Lump-sum: place all 3 sleeve buys at once with the configured deposit')
    .option('--amount <usd>', 'override the deposit amount from config')
    .action(async (opts: { amount?: string }) => {
      const config = await loadConfig();
      if (!config) {
        console.error('  ✖ no config — run `marketmind init --mode lump --deposit <usd>` first.');
        process.exit(1);
      }
      const preset = STRATEGIES[config.strategy];
      const amount = opts.amount ? Number(opts.amount) : config.total_deposit_usd;
      if (!Number.isFinite(amount) || amount <= 0) {
        console.error('  ✖ amount must be a positive number');
        process.exit(1);
      }

      const dogdata = new DogDataClient();
      const price = await getPrice(dogdata);
      if (!price) {
        console.error('  ✖ could not fetch $DOG price from dogdata.xyz');
        process.exit(1);
      }

      const bridge = new KrakenBridge();
      const executor = new KrakenExecutor(bridge);
      const split = splitDCA(preset, amount);
      const refId = 'lump-' + randomUUID().slice(0, 8);

      const entries: LedgerEntry[] = [];
      let anySimulated = false;

      for (const sleeve of ['hodl', 'realize', 'trade'] as SleeveName[]) {
        const usd = split[sleeve];
        if (usd <= 0) continue;
        const res = await executor.buy({
          symbol: SYMBOL,
          usd_amount: usd,
          price_usd: price,
          sleeve,
          type: 'lump',
          ref: refId,
        });
        entries.push(res.entry);
        if (res.simulated) anySimulated = true;
      }

      await appendMany(entries);

      const all = await readLedger();
      const snap = snapshot(all, price, new Date().toISOString());

      console.log('');
      console.log('  ✓ Lump allocation done  (ref ' + refId + ')' + (anySimulated ? '  [SIMULATED]' : ''));
      console.log('  $DOG ref price: $' + price.toFixed(6));
      console.log('');
      for (const e of entries) {
        console.log('  + ' + e.sleeve.padEnd(8) + '$' + e.usd_amount.toString().padStart(8) + '  →  ' + e.dog_qty.toFixed(2) + ' DOG');
      }
      console.log('');
      console.log('  Portfolio:');
      console.log('    HODL    ' + snap.sleeves.hodl.dog.toFixed(2).padStart(12) + ' DOG  ($' + snap.sleeves.hodl.mark_value.toFixed(2) + ')');
      console.log('    REALIZE ' + snap.sleeves.realize.dog.toFixed(2).padStart(12) + ' DOG  ($' + snap.sleeves.realize.mark_value.toFixed(2) + ')');
      console.log('    TRADE   ' + snap.sleeves.trade.dog.toFixed(2).padStart(12) + ' DOG  ($' + snap.sleeves.trade.mark_value.toFixed(2) + ')');
      console.log('    Total   ' + snap.total_dog.toFixed(2).padStart(12) + ' DOG  ($' + snap.total_mark.toFixed(2) + ')');
      console.log('');
    });
}

async function getPrice(dd: DogDataClient): Promise<number | null> {
  try {
    const k = await dd.getKrakenPrice();
    if (k && k.priceUSD > 0) return k.priceUSD;
  } catch { /* fall through */ }
  try {
    const prices = await dd.getPrices();
    const first = prices.find((p) => p.priceUSD > 0);
    if (first) return first.priceUSD;
  } catch { /* fall through */ }
  return null;
}
