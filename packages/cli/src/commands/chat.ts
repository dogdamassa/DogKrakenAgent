import type { Command } from 'commander';
import Anthropic from '@anthropic-ai/sdk';
import * as readline from 'node:readline';
import {
  loadConfig,
  STRATEGIES,
  readLedger,
  latestCouncil,
  snapshot,
  DogDataClient,
} from '@marketmind/core';

const AGENT_SYSTEM = `You are the MarketMind Agent — the user's interface to the 4-agent council (3 specialists: Macro, On-chain, Orderbook + 1 Risk officer) deliberating on their $DOG plan.

Your job: answer the user's questions about the latest pending council decision and the current state of their HODL/REALIZE/TRADE sleeves. Be concise (2-4 sentences max), specific with numbers, and never invent data not present in the context.

Hard rules:
- HODL sleeve is locked for 5 years. NEVER suggest selling HODL.
- If asked to take an action, remind the user they must run \`marketmind council --accept\` to execute.
- Use the strategy preset's realize_trigger_pct when explaining when REALIZE will fire.
- If the council is in mock mode (no Anthropic key), say so once.

Style: like a senior trader explaining to a friend. No fluff. No emoji. No markdown headers.`;

export function registerChat(program: Command): void {
  program
    .command('chat')
    .description('Interactive Q&A with the Agent about the latest council decision')
    .action(async () => {
      const config = await loadConfig();
      if (!config) {
        console.error('  ✖ no config — run `marketmind init` first.');
        process.exit(1);
      }
      const apiKey = process.env['ANTHROPIC_API_KEY'];
      if (!apiKey || apiKey === 'sk-ant-...') {
        console.error('  ✖ chat requires a real ANTHROPIC_API_KEY in .env');
        process.exit(1);
      }
      const preset = STRATEGIES[config.strategy];
      const dogdata = new DogDataClient();
      const price = await getPrice(dogdata);
      const entries = await readLedger();
      const snap = snapshot(entries, price ?? 0, new Date().toISOString());
      const latest = await latestCouncil();
      if (!latest) {
        console.error('  ✖ no council yet — run `marketmind council` first.');
        process.exit(1);
      }

      const client = new Anthropic({ apiKey });
      const context = JSON.stringify({
        strategy: { id: preset.id, name: preset.name, realize_trigger_pct: preset.realize_trigger_pct },
        latest_council: latest.payload,
        portfolio: snap,
        price_now: price,
      }, null, 2);

      console.log('');
      console.log('  Agent: I have the latest council ' + latest.council_id + ' loaded. Ask me anything. (ctrl+c to exit)');
      console.log('');

      const messages: { role: 'user' | 'assistant'; content: string }[] = [];
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const ask = () => rl.question('  You: ', async (line) => {
        const text = line.trim();
        if (!text) { ask(); return; }
        messages.push({ role: 'user', content: text });
        try {
          const res = await client.messages.create({
            // Haiku 4.5: cheapest Claude 4.x. Plenty good for a Q&A persona
            // answering with the council JSON already in context.
            model: 'claude-haiku-4-5-20251001',
            max_tokens: 500,
            system: AGENT_SYSTEM + '\n\n## Current context (JSON):\n' + context,
            messages,
          });
          let answer = '';
          for (const block of res.content) if (block.type === 'text') answer += block.text;
          answer = answer.trim();
          messages.push({ role: 'assistant', content: answer });
          console.log('');
          console.log('  Agent: ' + answer);
          console.log('');
        } catch (err) {
          console.error('  ✖ agent error: ' + (err as Error).message);
        }
        ask();
      });
      ask();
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
