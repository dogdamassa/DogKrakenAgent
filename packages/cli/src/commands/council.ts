import type { Command } from 'commander';
import Anthropic from '@anthropic-ai/sdk';
import {
  loadConfig,
  STRATEGIES,
  readLedger,
  snapshot,
  KrakenBridge,
  KrakenExecutor,
  DogDataClient,
  appendLedger,
  appendCouncil,
  type LedgerEntry,
  type SleeveName,
} from '@marketmind/core';
import { runDogCouncil } from '@marketmind/agents';

const SYMBOL = 'DOG/USD';

export function registerCouncil(program: Command): void {
  program
    .command('council')
    .description('Run one council cycle (Macro/On-chain/Orderbook/Risk) and show the pending decision')
    .option('--accept', 'auto-accept and execute the decision (otherwise prints only)', false)
    .action(async (opts: { accept: boolean }) => {
      const config = await loadConfig();
      if (!config) {
        console.error('  ✖ no config — run `marketmind init` first.');
        process.exit(1);
      }
      const preset = STRATEGIES[config.strategy];
      const dogdata = new DogDataClient();
      const price = await getPrice(dogdata);
      if (!price) {
        console.error('  ✖ could not fetch $DOG price from dogdata.xyz');
        process.exit(1);
      }
      const bridge = new KrakenBridge();
      const entries = await readLedger();
      const snap = snapshot(entries, price, new Date().toISOString());

      const apiKey = process.env.ANTHROPIC_API_KEY;
      const anthropic = apiKey && apiKey !== 'sk-ant-...' ? new Anthropic({ apiKey }) : undefined;

      const decision = await runDogCouncil({
        strategy: preset,
        entries,
        snapshot: snap,
        dogdata,
        kraken: bridge,
        anthropic,
      });

      // Persist every council decision (pending or executed) so history + chat
      // can reason about prior calls.
      await appendCouncil({
        council_id: decision.council_id,
        ts: decision.ts,
        status: decision.status,
        payload: decision,
      });

      printDecision(decision, !!anthropic);

      if (!opts.accept) {
        console.log('  Re-run with --accept to execute.');
        console.log('');
        return;
      }

      if (decision.risk.veto || decision.risk.action === 'hold') {
        console.log('  → nothing to execute (' + decision.risk.action + (decision.risk.veto ? ', vetoed' : '') + ').');
        console.log('');
        return;
      }

      // Execute against the named sleeve.
      const sleeve = decision.risk.sleeve as SleeveName;
      const executor = new KrakenExecutor(bridge);

      let entry: LedgerEntry;
      let simulated = false;

      if (decision.risk.action === 'buy' || decision.risk.action === 'rebuy') {
        const baseUsd = decision.risk.sleeve === 'trade'
          ? snap.sleeves.trade.mark_value + snap.sleeves.trade.cost_basis_usd
          : snap.sleeves.realize.mark_value + snap.sleeves.realize.cost_basis_usd;
        const usd = Math.max(preset.min_kraken_order_usd, baseUsd * (decision.risk.size_pct / 100));
        const r = await executor.buy({
          symbol: SYMBOL, usd_amount: usd, price_usd: price,
          sleeve, type: decision.risk.action === 'rebuy' ? 'rebuy' : 'trade',
          ref: decision.council_id,
        });
        entry = r.entry; simulated = r.simulated;
      } else {
        // sell or realize
        const sourceDog = snap.sleeves[sleeve].dog;
        const dogToSell = sourceDog * (decision.risk.size_pct / 100);
        if (dogToSell <= 0) {
          console.log('  → no DOG in ' + sleeve + ' sleeve to ' + decision.risk.action + '.');
          console.log('');
          return;
        }
        const r = await executor.sell({
          symbol: SYMBOL, dog_qty: dogToSell, price_usd: price,
          sleeve, type: decision.risk.action === 'realize' ? 'realize' : 'trade',
          ref: decision.council_id,
        });
        entry = r.entry; simulated = r.simulated;
      }

      await appendLedger(entry);
      // Mark the council as executed in the history.
      await appendCouncil({
        council_id: decision.council_id,
        ts: new Date().toISOString(),
        status: 'executed',
        payload: { ...decision, status: 'executed', executed_entry: entry },
      });
      console.log('  ✓ executed  ' + entry.side + ' ' + entry.dog_qty.toFixed(2) + ' DOG @ $' + entry.price_usd.toFixed(6) + (simulated ? '  [SIMULATED]' : ''));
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

function printDecision(d: { council_id: string; ts: string; macro: { regime: string; conviction: number; thesis: string }; onchain: { bias: string; conviction: number; thesis: string }; orderbook: { bias: string; conviction: number; thesis: string }; risk: { action: string; sleeve: string; size_pct: number; veto: boolean; rationale: string; triggers_hit: string[] } }, real: boolean): void {
  console.log('');
  console.log('  ━━ Council ' + d.council_id + '  ' + d.ts.slice(11, 19) + 'Z  ' + (real ? '(live)' : '(mock — set ANTHROPIC_API_KEY for live agents)'));
  console.log('  MACRO     ' + light(d.macro.regime.padEnd(10)) + ' ' + fmtConv(d.macro.conviction) + '   ' + d.macro.thesis);
  console.log('  ONCHAIN   ' + light(d.onchain.bias.padEnd(10)) + ' ' + fmtConv(d.onchain.conviction) + '   ' + d.onchain.thesis);
  console.log('  ORDERBOOK ' + light(d.orderbook.bias.padEnd(10)) + ' ' + fmtConv(d.orderbook.conviction) + '   ' + d.orderbook.thesis);
  console.log('  RISK      → ' + d.risk.action.toUpperCase() + ' sleeve ' + d.risk.sleeve.toUpperCase() + ' @ ' + d.risk.size_pct + '%' + (d.risk.veto ? '   [VETO]' : ''));
  if (d.risk.triggers_hit.length) console.log('         triggers: ' + d.risk.triggers_hit.join(', '));
  console.log('         ' + d.risk.rationale);
  console.log('');
}

function fmtConv(n: number): string {
  const sign = n > 0 ? '+' : '';
  return (sign + n.toFixed(2)).padStart(5);
}

function light(s: string): string {
  return s;
}
