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

export function registerDca(program: Command): void {
  program
    .command('dca')
    .description('Execute one DCA buy — splits the configured amount across the 3 sleeves')
    .option('--amount <usd>', 'override the per-buy amount from config')
    .action(async (opts: { amount?: string }) => {
      const config = await loadConfig();
      if (!config) {
        console.error('  ✖ no config — run `marketmind init` first.');
        process.exit(1);
      }
      if (config.mode === 'lump' && !opts.amount) {
        console.error('  ✖ config is in LUMP mode. Use `marketmind allocate` for the lump buy, or pass --amount for an ad-hoc DCA.');
        process.exit(1);
      }
      const preset = STRATEGIES[config.strategy];
      const amount = opts.amount ? Number(opts.amount) : config.dca?.amount_usd;
      if (amount === undefined) {
        console.error('  ✖ no DCA amount configured — pass --amount or run init in dca mode.');
        process.exit(1);
      }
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
      const refId = 'dca-' + randomUUID().slice(0, 8);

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
          type: 'dca',
          ref: refId,
        });
        entries.push(res.entry);
        if (res.simulated) anySimulated = true;
      }

      await appendMany(entries);

      const all = await readLedger();
      const snap = snapshot(all, price, new Date().toISOString());

      console.log('');
      console.log('  ✓ DCA executed  (ref ' + refId + ')' + (anySimulated ? '  [SIMULATED — kraken CLI not on PATH]' : ''));
      console.log('  $DOG ref price: $' + price.toFixed(6));
      console.log('');
      for (const e of entries) {
        console.log('  + ' + e.sleeve.padEnd(8) + '$' + e.usd_amount.toString().padStart(6) + '  →  ' + e.dog_qty.toFixed(2) + ' DOG');
      }
      console.log('');
      console.log('  After this buy:');
      console.log('    HODL    ' + snap.sleeves.hodl.dog.toFixed(2).padStart(10) + ' DOG  ($' + snap.sleeves.hodl.mark_value.toFixed(2) + ')');
      console.log('    REALIZE ' + snap.sleeves.realize.dog.toFixed(2).padStart(10) + ' DOG  ($' + snap.sleeves.realize.mark_value.toFixed(2) + ')');
      console.log('    TRADE   ' + snap.sleeves.trade.dog.toFixed(2).padStart(10) + ' DOG  ($' + snap.sleeves.trade.mark_value.toFixed(2) + ')');
      console.log('    Total   ' + snap.total_dog.toFixed(2).padStart(10) + ' DOG  ($' + snap.total_mark.toFixed(2) + ')   PnL ' + fmtPct(snap.total_pnl_pct));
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

function fmtPct(n: number): string {
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}
