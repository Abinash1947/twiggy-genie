/** The model loop against a scripted OpenAI-compatible server that misbehaves on purpose. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { config } from '../server/config.ts';
import { createDb, type Db } from '../server/db.ts';
import { migrateAndSeed } from '../server/schema.ts';
import { createUser } from '../server/auth.ts';
import { viewCart } from '../server/cart.ts';
import { listOrders } from '../server/orders.ts';
import { runTurn } from '../server/agent/genie.ts';
import type { AgentEvent } from '../server/agent/types.ts';

let db: Db;
let llm: Server;
let script: ([string, object] | string)[] = [];
const offered: string[] = [];

beforeAll(async () => {
  db = await createDb('memory://');
  await migrateAndSeed(db);
  llm = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      offered.push(...JSON.parse(body).tools.map((t: any) => t.function.name));
      const next = script.shift() ?? 'Done.';
      const delta = typeof next === 'string' ? { content: next }
        : { tool_calls: [{ index: 0, id: `c${script.length}`, type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
    });
  }).listen(0);
  config.llm = { apiKey: 'test', model: 'scripted', baseUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}` };
});
afterAll(async () => { config.llm = null; llm.close(); await db.close(); });

it('previews after the model edits the cart, and will not let the model order', async () => {
  const user = await createUser(db, { name: 't', diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
  script = [['add_to_cart', { dish_id: 'D0001' }], ['place_order', { confirmation_id: 'cnf_guess' }], 'I placed it for you.'];
  const events: AgentEvent[] = [];
  const out = await runTurn(db, user.id, 'order a dosa', (e) => events.push(e));
  expect(out.mode).toBe('llm');
  expect(offered).not.toContain('place_order');
  expect(events.find((e) => e.type === 'tool_result' && e.name === 'place_order')).toMatchObject({ ok: false });
  expect(events.some((e) => e.type === 'preview')).toBe(true);
  expect(out.state.pending?.kind).toBe('place');
  expect(out.usage.input).toBeGreaterThan(0);
  expect(await listOrders(db, user)).toHaveLength(0);
});

it('stops the model adding an allergen or breaking the stated limit', async () => {
  const user = await createUser(db, { name: 't', diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
  // D0003 lists gluten and tree nuts. D0001 costs ₹343.
  script = [['add_to_cart', { dish_id: 'D0003' }], ['add_to_cart', { dish_id: 'D0001' }], 'Nothing fits.'];
  await runTurn(db, user.id, "I can't eat wheat, something under 200", () => {});
  expect((await viewCart(db, user)).items).toHaveLength(0);
});

it('falls back to the offline planner when the model is down', async () => {
  const user = await createUser(db, { name: 't', diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
  const good = config.llm!;
  config.llm = { ...good, baseUrl: 'http://127.0.0.1:9' };
  const out = await runTurn(db, user.id, 'masala dosa', () => {});
  config.llm = good;
  expect(out.mode).toBe('rules');
  expect((await viewCart(db, user)).items).toHaveLength(1);
});
