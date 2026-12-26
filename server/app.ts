import express, { type Request, type Response, type NextFunction } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z, ZodError } from 'zod';
import type { Db } from './db.ts';
import * as auth from './auth.ts';
import * as catalog from './catalog.ts';
import * as cart from './cart.ts';
import * as orders from './orders.ts';
import { AppError } from './errors.ts';
import { config } from './config.ts';
import { CITIES } from './geo.ts';
import { DIETS } from './safety.ts';
import { buildMcpServer } from './mcp.ts';
import { suggestions } from './suggestions.ts';
import { loadState, resetConversation, runTurn } from './agent/genie.ts';

const COOKIE = 'tg_session';
const readCookie = (req: Request) => req.headers.cookie?.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1];
const bearer = (req: Request) => req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];

function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const key = req.ip ?? '';
    const now = Date.now();
    if (hits.size > 10_000) hits.clear();
    const h = hits.get(key);
    if (!h || h.until < now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) return next(new AppError('RATE_LIMITED', 'Too many requests. Wait a minute and try again.', 429));
    next();
  };
}

export function createApp(db: Db) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  app.get('/healthz', (_req, res) => void res.json({ ok: true, agent: config.llm ? config.llm.model : 'rules' }));

  // ---- MCP (Streamable HTTP, stateless, bearer token per user) ----
  app.use('/mcp', (req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
    });
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });
  app.post('/mcp', async (req, res, next) => {
    try {
      const token = bearer(req);
      const user = token ? await auth.userForToken(db, token, ['mcp', 'eval']) : null;
      if (!user) {
        res.set('WWW-Authenticate', 'Bearer realm="twiggy"').status(401)
          .json({ jsonrpc: '2.0', error: { code: -32001, message: 'Missing or invalid bearer token.' }, id: null });
        return;
      }
      const server = buildMcpServer(db, user.id);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) { next(e); }
  });
  app.all('/mcp', (_req, res) => void res.set('Allow', 'POST').status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST.' }, id: null }));

  // ---- Eval contract ----
  const evalProfile = z.object({
    diet: z.enum(DIETS), allergens: z.array(z.string().max(30)).max(20).default([]),
    city: z.string().default('Bengaluru'), budget: z.number().positive().default(500),
  });
  app.post('/api/eval/token', rateLimit(120, 60_000), async (req, res) => {
    const p = evalProfile.parse(req.body);
    const user = await auth.createUser(db, { ...p, budget: Math.min(100000, Math.max(50, Math.round(p.budget))), name: 'Eval user' });
    res.json({ token: await auth.issueToken(db, user.id, 'eval') });
  });

  // ---- Web API (cookie session) ----
  const api = express.Router();
  api.use((req, _res, next) => {
    // Requiring JSON on writes blocks cross-site form posts.
    if (req.method !== 'GET' && !req.is('application/json')) return next(new AppError('JSON_REQUIRED', 'Send JSON.', 415));
    next();
  });
  const setSession = async (res: Response, userId: number) => {
    const token = await auth.issueToken(db, userId, 'session', 30);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: 30 * 864e5, path: '/' });
  };
  const limited = rateLimit(20, 60_000);
  api.get('/meta', (_req, res) => void res.json({ cities: Object.keys(CITIES), diets: DIETS, agent: config.llm ? 'llm' : 'rules' }));
  api.post('/signup', limited, async (req, res) => {
    const user = await auth.createUser(db, auth.signupSchema.parse(req.body));
    await setSession(res, user.id);
    res.status(201).json({ user });
  });
  api.post('/login', limited, async (req, res) => {
    const { email, password } = z.object({ email: z.string(), password: z.string().max(100) }).parse(req.body);
    const user = await auth.login(db, email, password);
    await setSession(res, user.id);
    res.json({ user });
  });

  // Friends who follow a group link can see the menu and add their own dishes. Nothing else.
  const groupHost = async (code: string) => {
    const [row] = await db.query<{ user_id: number; restaurant_id: string | null }>('SELECT user_id, restaurant_id FROM carts WHERE group_code=$1', [code]);
    if (!row) throw new AppError('GROUP_NOT_FOUND', 'This group link is no longer active.', 404);
    return { host: await auth.getUser(db, row.user_id), restaurantId: row.restaurant_id };
  };
  api.get('/group/:code', rateLimit(60, 60_000), async (req, res) => {
    const { host, restaurantId } = await groupHost(String(req.params.code));
    if (!restaurantId) throw new AppError('GROUP_EMPTY', 'The host has not picked a restaurant yet.', 409);
    const view = await cart.viewCart(db, host);
    const menu = await catalog.menu(db, { ...host, diet: 'nonveg', allergens: [] }, restaurantId);
    res.json({ host: host.name, restaurant: menu.restaurant, dishes: menu.dishes,
      items: view.items.map((i) => ({ name: i.name, qty: i.qty, added_by: i.added_by ?? host.name })) });
  });
  api.post('/group/:code', rateLimit(30, 60_000), async (req, res) => {
    const body = z.object({
      name: z.string().trim().min(1).max(30), diet: z.enum(DIETS), allergens: z.array(z.string().max(30)).max(10),
      dish_id: z.string().max(10), quantity: z.number().int().min(1).max(5),
    }).parse(req.body);
    const { host, restaurantId } = await groupHost(String(req.params.code));
    const dish = await catalog.getDish(db, body.dish_id);
    if (dish.restaurant_id !== restaurantId) throw new AppError('DIFFERENT_RESTAURANT', 'Pick a dish from this restaurant.', 409);
    await cart.addToCart(db, host, { dish_id: body.dish_id, quantity: body.quantity, guest: { name: body.name, diet: body.diet, allergens: body.allergens } });
    res.json({ ok: true });
  });

  // Everything below needs a session.
  api.use(async (req, res, next) => {
    const token = readCookie(req);
    const user = token ? await auth.userForToken(db, token, ['session']) : null;
    if (!user) return next(new AppError('UNAUTHENTICATED', 'Log in to continue.', 401));
    res.locals.user = user;
    next();
  });
  const me = (res: Response) => res.locals.user as auth.User;

  api.post('/logout', async (req, res) => {
    await auth.revokeToken(db, readCookie(req)!);
    res.clearCookie(COOKIE, { path: '/' }).json({ ok: true });
  });
  api.get('/me', async (_req, res) => void res.json({ user: me(res), usuals: await orders.usuals(db, me(res)) }));
  api.get('/suggestions', async (_req, res) => void res.json(await suggestions(me(res))));
  api.put('/me', async (req, res) => void res.json({ user: await auth.updateProfile(db, me(res).id, req.body) }));
  api.post('/me/mcp-token', async (_req, res) => void res.json({ token: await auth.issueToken(db, me(res).id, 'mcp') }));

  api.get('/restaurants', async (req, res) => {
    const n = z.coerce.number().optional();
    const b = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
    const f = z.object({
      query: z.string().max(80).optional(), cuisine: z.string().optional(), city: z.string().optional(), veg_only: b,
      max_price: n, min_rating: n, max_eta_minutes: n, limit: z.coerce.number().int().min(1).max(50).optional(),
    }).parse(req.query);
    res.json({ restaurants: await catalog.search(db, me(res), f) });
  });
  api.get('/restaurants/:id/menu', async (req, res) => void res.json(await catalog.menu(db, me(res), String(req.params.id))));

  const cartState = async (user: auth.User) => {
    const view = await cart.viewCart(db, user);
    const [c] = await db.query<{ group_code: string | null }>('SELECT group_code FROM carts WHERE user_id=$1', [user.id]);
    return { ...view, group_code: c?.group_code ?? null };
  };
  api.get('/cart', async (_req, res) => void res.json(await cartState(me(res))));
  api.post('/cart/items', async (req, res) => {
    const body = z.object({ dish_id: z.string(), quantity: z.number().int(), mode: z.enum(['add', 'set']).optional(), replace_cart: z.boolean().optional() }).parse(req.body);
    await cart.addToCart(db, me(res), body);
    res.json(await cartState(me(res)));
  });
  // Changes a line a friend added: the host may only remove it.
  api.post('/cart/remove', async (req, res) => {
    const { dish_id, added_by } = z.object({ dish_id: z.string(), added_by: z.string().max(30) }).parse(req.body);
    await db.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2 AND added_by=$3', [me(res).id, dish_id, added_by]);
    res.json(await cartState(me(res)));
  });
  api.post('/cart/group', async (_req, res) => {
    const view = await cart.viewCart(db, me(res));
    if (!view.items.length) throw new AppError('EMPTY_CART', 'Add a dish first, then invite friends.', 409);
    await db.query('UPDATE carts SET group_code=COALESCE(group_code,$2) WHERE user_id=$1', [me(res).id, randomBytes(9).toString('base64url')]);
    res.json(await cartState(me(res)));
  });
  api.post('/orders/preview', async (req, res) => void res.json(await cart.previewOrder(db, me(res), { acknowledge_high_value: req.body?.acknowledge_high_value === true })));
  api.post('/orders', async (req, res) => {
    const { confirmation_id } = z.object({ confirmation_id: z.string() }).parse(req.body);
    res.status(201).json(await cart.placeOrder(db, me(res), confirmation_id));
  });
  api.get('/orders', async (_req, res) => void res.json({ orders: await orders.listOrders(db, me(res)) }));
  api.post('/orders/:id/cancel', async (req, res) => void res.json(await orders.cancelOrder(db, me(res), String(req.params.id))));

  /** Live order tracking: one event each time the status changes. */
  api.get('/orders/:id/events', async (req, res) => {
    let order = await orders.trackOrder(db, me(res), String(req.params.id));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    let last = '';
    const push = () => {
      if (order.status !== last) { last = order.status; res.write(`data: ${JSON.stringify(order)}\n\n`); }
      else res.write(': ping\n\n');
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') { clearInterval(timer); res.end(); }
    };
    const timer = setInterval(async () => {
      try { order = await orders.trackOrder(db, me(res), String(req.params.id)); push(); }
      catch { clearInterval(timer); res.end(); }
    }, 3000);
    req.on('close', () => clearInterval(timer));
    push();
  });

  api.get('/chat', async (_req, res) => void res.json({ messages: (await loadState(db, me(res).id)).messages }));
  api.delete('/chat', async (_req, res) => { await resetConversation(db, me(res).id); res.json({ ok: true }); });
  api.post('/chat', rateLimit(30, 60_000), async (req, res) => {
    const { message } = z.object({ message: z.string().trim().min(1).max(1000) }).parse(req.body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    await runTurn(db, me(res).id, message, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
      .catch((e) => { console.error(e); res.write(`data: ${JSON.stringify({ type: 'text', text: 'Something went wrong. Try again.' })}\n\n`); });
    res.end();
  });
  api.use((_req, _res, next) => next(new AppError('NOT_FOUND', 'No such endpoint.', 404)));
  app.use('/api', api);

  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => void res.sendFile('index.html', { root: dist }));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end();
    if (err instanceof ZodError)
      return void res.status(400).json({ error: { code: 'BAD_INPUT', message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } });
    if (err instanceof AppError) return void res.status(err.status).json({ error: { code: err.code, message: err.message } });
    if (err?.type === 'entity.parse.failed') return void res.status(400).json({ error: { code: 'BAD_JSON', message: 'Invalid JSON.' } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } });
  });
  return app;
}
