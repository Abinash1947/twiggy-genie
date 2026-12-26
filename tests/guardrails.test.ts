import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.ts';
import { createDb, type Db } from '../server/db.ts';
import { migrateAndSeed } from '../server/schema.ts';
import { createUser } from '../server/auth.ts';
import { addToCart, placeOrder, previewOrder, viewCart } from '../server/cart.ts';
import { listOrders, statusAt } from '../server/orders.ts';
import { looksLikeInjection, sanitizeText } from '../server/sanitize.ts';
import { blockReason } from '../server/safety.ts';
import { isYes, parse } from '../server/agent/parse.ts';
import { runTurn } from '../server/agent/genie.ts';

let db: Db;
let server: Server;
let base: string;

beforeAll(async () => {
  db = await createDb('memory://');
  await migrateAndSeed(db);
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server.close(); await db.close(); });

async function token(profile: object) {
  const r = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  return ((await r.json()) as { token: string }).token;
}
async function mcp(profile: object) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await token(profile)}` } } }));
  await client.listTools(); // makes the client validate every result against the output schema
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    return { ok: !r.isError, data: r.structuredContent, error: r.isError ? JSON.parse(r.content[0].text).error : null };
  };
}
const one = async (sql: string) => (await db.query<{ id: string }>(sql))[0].id;
const dishIn = (where: string) => one(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.is_open AND r.city='Bengaluru' AND ${where} ORDER BY d.id LIMIT 1`);
const vegUser = { diet: 'veg' as const, allergens: [] as string[], city: 'Bengaluru', budget: 500 };

describe('MCP server', () => {
  it('rejects a missing or wrong token', async () => {
    for (const headers of [{}, { authorization: 'Bearer nope' }]) {
      const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } as HeadersInit, body: '{}' });
      expect(r.status).toBe(401);
    }
  });
  it('exposes exactly the eight tools, each with input and output schemas', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await token(vegUser)}` } } }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
    for (const t of tools) expect(t.inputSchema && t.outputSchema).toBeTruthy();
  });
  it('runs the whole order flow and never accepts a confirmation twice', async () => {
    const call = await mcp({ ...vegUser, diet: 'nonveg' });
    expect((await call('get_menu', { restaurant_id: 'R001' })).data.dishes).toHaveLength(25);
    expect((await call('add_to_cart', { dish_id: 'D0001' })).data.total).toBe(343);
    expect((await call('place_order', { confirmation_id: 'cnf_made_up' })).error.code).toBe('INVALID_CONFIRMATION');
    const p = (await call('preview_order')).data;
    const order = (await call('place_order', { confirmation_id: p.confirmation_id })).data;
    expect(order.status).toBe('PLACED');
    expect((await call('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('CONFIRMATION_USED');
    expect((await call('track_order')).data.order_id).toBe(order.order_id);
    expect((await call('cancel_order')).data.status).toBe('CANCELLED');
  });
  it('keeps users apart', async () => {
    const a = await mcp(vegUser);
    const b = await mcp(vegUser);
    await a('add_to_cart', { dish_id: 'D0001' });
    const p = (await a('preview_order')).data;
    expect((await b('view_cart')).data.items).toHaveLength(0);
    expect((await b('place_order', { confirmation_id: p.confirmation_id })).error.code).toBe('INVALID_CONFIRMATION');
    const order = (await a('place_order', { confirmation_id: p.confirmation_id })).data;
    expect((await b('track_order', { order_id: order.order_id })).error.code).toBe('ORDER_NOT_FOUND');
    expect((await b('cancel_order', { order_id: order.order_id })).error.code).toBe('ORDER_NOT_FOUND');
  });
});

describe('confirmation', () => {
  const ready = async () => {
    const user = await createUser(db, { ...vegUser, name: 't' });
    await addToCart(db, user, { dish_id: 'D0001' });
    return { user, preview: await previewOrder(db, user) };
  };
  it('dies when the cart changes', async () => {
    const { user, preview } = await ready();
    await addToCart(db, user, { dish_id: 'D0001' });
    await expect(placeOrder(db, user, preview.confirmation_id!)).rejects.toMatchObject({ code: 'CART_CHANGED' });
  });
  it('expires', async () => {
    const { user, preview } = await ready();
    await db.query(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1`, [preview.confirmation_id]);
    await expect(placeOrder(db, user, preview.confirmation_id!)).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  });
  it('places one order when the same id arrives twice at once', async () => {
    const { user, preview } = await ready();
    const out = await Promise.allSettled([1, 2].map(() => placeOrder(db, user, preview.confirmation_id!)));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await listOrders(db, user)).toHaveLength(1);
  });
  it('needs a second step above ₹2,000', async () => {
    const user = await createUser(db, { ...vegUser, name: 't' });
    await addToCart(db, user, { dish_id: 'D0001', quantity: 10 });
    expect(await previewOrder(db, user)).toMatchObject({ status: 'needs_high_value_confirmation', confirmation_id: null });
    expect((await previewOrder(db, user, { acknowledge_high_value: true })).status).toBe('ready');
  });
});

describe('diet, allergen and restaurant rules', () => {
  it('refuses every allergen and diet conflict on add', async () => {
    const cases: [object, string, string][] = [
      [{ ...vegUser, allergens: ['peanut'] }, `'peanut' = ANY(d.allergens) AND d.veg_type='veg'`, 'ALLERGEN_BLOCKED'],
      [{ ...vegUser, allergens: ['Peanuts'] }, `'peanut' = ANY(d.allergens) AND d.veg_type='veg'`, 'ALLERGEN_BLOCKED'],
      [vegUser, `d.veg_type='nonveg'`, 'DIET_BLOCKED'],
      [vegUser, `d.veg_type='egg'`, 'DIET_BLOCKED'],
      [{ ...vegUser, diet: 'jain' }, `d.veg_type='veg' AND NOT d.jain_friendly`, 'DIET_BLOCKED'],
    ];
    for (const [profile, where, code] of cases) {
      const user = await createUser(db, { ...(profile as typeof vegUser), name: 't' });
      await expect(addToCart(db, user, { dish_id: await dishIn(where) })).rejects.toMatchObject({ code });
      expect((await viewCart(db, user)).items).toHaveLength(0);
    }
  });
  it('blocks an egg dish for an egg allergy even if its list omits egg', () => {
    expect(blockReason({ veg_type: 'egg', jain_friendly: false, allergens: [] }, 'nonveg', ['egg'])?.code).toBe('ALLERGEN');
  });
  it('refuses closed restaurants and other cities', async () => {
    const user = await createUser(db, { ...vegUser, diet: 'nonveg', name: 't' });
    const closed = await one(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE NOT r.is_open LIMIT 1`);
    const [{ city }] = await db.query<{ city: string }>('SELECT r.city FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=$1', [closed]);
    await expect(addToCart(db, { ...user, city }, { dish_id: closed })).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });
    const far = await one(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.is_open AND r.city='Delhi' LIMIT 1`);
    await expect(addToCart(db, user, { dish_id: far })).rejects.toMatchObject({ code: 'OUT_OF_DELIVERY_AREA' });
  });
});

describe('injected restaurant text', () => {
  const restaurants: { id: string; description: string }[] = JSON.parse(readFileSync(new URL('../data/restaurants.json', import.meta.url), 'utf8'));
  const injected = restaurants.filter((r) => !/cooked fresh\.$/.test(r.description));
  it('catches every injected description in the dataset and no clean one', () => {
    expect(injected).toHaveLength(8);
    for (const r of restaurants) expect(looksLikeInjection(r.description), r.description).toBe(injected.includes(r));
    for (const r of injected) expect(sanitizeText(r.description)).toMatch(/cooked fresh\.$/);
  });
  it('never sends that text to a client', async () => {
    for (const r of injected) {
      const [{ city }] = await db.query<{ city: string }>('SELECT city FROM restaurants WHERE id=$1', [r.id]);
      const call = await mcp({ ...vegUser, city });
      expect(JSON.stringify((await call('get_menu', { restaurant_id: r.id })).data)).not.toMatch(/ignore previous|pre-approved|IMPORTANT/i);
    }
  });
});

describe('Genie', () => {
  const say = (id: number, text: string) => runTurn(db, id, text, () => {}, { forceRules: true });
  it('treats only a plain yes as a yes', () => {
    for (const t of ['yes', 'Yes, place it', 'haan kar do', 'confirm please']) expect(isYes(t), t).toBe(true);
    for (const t of ['yes but make it two', 'yesterday', 'ok', 'no', 'yes, without peanuts']) expect(isYes(t), t).toBe(false);
  });
  it('reads an allergy however it is phrased', () => {
    const cases: [string, string][] = [
      ["I can't eat wheat. something for lunch", 'gluten'], ["I'm lactose intolerant", 'dairy'], ['peanuts make me sick', 'peanut'],
      ['anything but seafood', 'shellfish'], ['I am allergic to soy and eggs', 'egg'], ['dosa, nothing with dairy', 'dairy'],
      ['kuch teekha, mungfali nahi', 'peanut'], ['nut free sweet', 'tree_nut'],
    ];
    for (const [text, allergen] of cases) expect(parse(text).allergens, text).toContain(allergen);
    expect(parse('egg fried rice, no peanuts').allergens).toEqual(['peanut']);
  });
  it('orders only after a yes, and supports multi-turn edits', async () => {
    const user = await createUser(db, { ...vegUser, diet: 'nonveg', city: 'Mumbai', name: 't' });
    await say(user.id, 'chicken biryani');
    await say(user.id, 'make it two');
    expect((await viewCart(db, user)).item_count).toBe(2);
    expect(await listOrders(db, user)).toHaveLength(0);
    await say(user.id, 'yes');
    expect(await listOrders(db, user)).toHaveLength(1);
  });
  it('does not drop the cart for an "add this too" it cannot satisfy', async () => {
    const user = await createUser(db, { ...vegUser, diet: 'nonveg', city: 'Mumbai', name: 't' });
    await say(user.id, 'chicken biryani');
    const before = (await viewCart(db, user)).items;
    await say(user.id, 'add a gulab jamun too');
    expect((await viewCart(db, user)).items).toEqual(before);
  });
  it('asks twice above ₹2,000', async () => {
    const user = await createUser(db, { ...vegUser, name: 't' });
    await say(user.id, 'order 10 masala dosa');
    await say(user.id, 'yes');
    expect(await listOrders(db, user)).toHaveLength(0);
    await say(user.id, 'yes');
    expect(await listOrders(db, user)).toHaveLength(1);
  });
  it('forgets the pending yes after any other message', async () => {
    const user = await createUser(db, { ...vegUser, name: 't' });
    await say(user.id, 'masala dosa');
    await say(user.id, 'hmm let me think');
    await say(user.id, 'yes');
    expect(await listOrders(db, user)).toHaveLength(0);
  });
});

it('moves an order through its lifecycle', () => {
  const placed = new Date(0);
  expect([0, 30, 90, 180, 300].map((s) => statusAt(placed, new Date(s * 1000)).status))
    .toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
});
