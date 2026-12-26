/**
 * The host around the planner. Ordering rules live here, in code:
 * - the model cannot call place_order; only the user's own "yes" to a shown preview does
 * - every cart change is followed by a preview
 * - above ₹2,000 the user is asked a second time
 * - limits the user states are applied to the tool arguments
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Db } from '../db.ts';
import { getUser } from '../auth.ts';
import { getDish } from '../catalog.ts';
import { viewCart } from '../cart.ts';
import { config } from '../config.ts';
import { buildMcpServer } from '../mcp.ts';
import { stricterDiet } from '../safety.ts';
import { isHinglish, isNo, isYes, parse } from './parse.ts';
import { rulesPlanner, followUp } from './rules.ts';
import { llmPlanner } from './llm.ts';
import { freshState, type AgentEvent, type AgentState, type ToolResult, type Turn } from './types.ts';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

export async function loadState(db: Db, userId: number): Promise<AgentState> {
  const [row] = await db.query<{ state: AgentState }>('SELECT state FROM conversations WHERE user_id=$1', [userId]);
  return row?.state ?? freshState();
}
const saveState = (db: Db, userId: number, state: AgentState) => db.query(
  `INSERT INTO conversations (user_id, state) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET state=$2::jsonb`,
  [userId, JSON.stringify(state)]);
export const resetConversation = (db: Db, userId: number) => db.query('DELETE FROM conversations WHERE user_id=$1', [userId]);

const busy = new Map<number, Promise<unknown>>();
/** One turn at a time per user, so two quick messages cannot race each other. */
export function runTurn(db: Db, userId: number, text: string, emit: (e: AgentEvent) => void, opts: { forceRules?: boolean } = {}) {
  const next = (busy.get(userId) ?? Promise.resolve()).catch(() => {}).then(() => turnOnce(db, userId, text, emit, opts));
  busy.set(userId, next);
  return next;
}

function summarize(name: string, r: ToolResult): string {
  if (!r.ok) return r.error!.message;
  const d = r.data;
  if (name === 'search_restaurants') return `${d.restaurants.length} restaurant${d.restaurants.length === 1 ? '' : 's'} with safe matches`;
  if (name === 'get_menu') return `${d.dishes.filter((x: any) => x.orderable).length} of ${d.dishes.length} dishes are safe for you`;
  if (name === 'preview_order') return d.status === 'ready' ? `Bill ${rupees(d.cart.total)}, waiting for your yes` : `Bill ${rupees(d.cart.total)} needs a second confirmation`;
  if (name === 'place_order') return `Order ${d.order_id} placed`;
  if (name === 'track_order' || name === 'cancel_order') return `${d.order_id} is ${d.status.replace(/_/g, ' ').toLowerCase()}`;
  return d.items.length ? `Cart: ${d.item_count} item${d.item_count > 1 ? 's' : ''}, ${rupees(d.total)}` : 'Cart is empty';
}

async function turnOnce(db: Db, userId: number, userText: string, emit: (e: AgentEvent) => void, opts: { forceRules?: boolean }) {
  const user = await getUser(db, userId);
  const state = await loadState(db, userId);

  // Genie reaches the tools through MCP, exactly like any outside assistant.
  const server = buildMcpServer(db, userId);
  const client = new Client({ name: 'genie', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);

  let reply = '';
  let toolCalls = 0;
  const usage = { input: 0, output: 0 };
  const say = (t: string) => { reply += t; emit({ type: 'text', text: t }); };

  const call: Turn['call'] = async (name, input, origin) => {
    const args: Record<string, any> = { ...input };
    const c = state.constraints;
    const id = `t${++toolCalls}`;
    const started = Date.now();
    let refused: string | null = null;

    if (name === 'search_restaurants') {
      args.exclude_allergens = [...new Set([...(args.exclude_allergens ?? []), ...c.allergens])];
      if (c.diet) args.diet = stricterDiet(c.diet, args.diet);
      if (c.maxEta) args.max_eta_minutes = Math.min(c.maxEta, args.max_eta_minutes ?? c.maxEta);
    }
    if (name === 'add_to_cart') {
      args.exclude_allergens = [...new Set([...(args.exclude_allergens ?? []), ...c.allergens])];
      if (args.quantity !== 0 && typeof args.dish_id === 'string') {
        const dish = await getDish(db, args.dish_id).catch(() => null);
        if (dish && c.diet) {
          const d = c.diet;
          if ((d === 'jain' && !dish.jain_friendly) || ((d === 'jain' || d === 'veg') && dish.veg_type !== 'veg') || (d === 'eggetarian' && dish.veg_type === 'nonveg'))
            refused = `The user asked for ${d} food and ${dish.name} is not.`;
        }
        if (dish && c.maxTotal) {
          const cart = await viewCart(db, user);
          const same = cart.restaurant_id === dish.restaurant_id;
          const old = same ? cart.items.find((i) => i.dish_id === dish.id && !i.added_by)?.qty ?? 0 : 0;
          const qty = args.quantity ?? 1;
          const total = (same ? cart.total : 0) - old * dish.price + (args.mode === 'set' ? qty : old + qty) * dish.price;
          // A swap adds before it removes, so allow one item of headroom while editing.
          const swapping = same && args.mode === 'set' && old === 0 && cart.items.length > 0;
          if (total > c.maxTotal && !swapping) refused = `That would make the order ${rupees(total)}, over the ${rupees(c.maxTotal)} limit.`;
        }
      }
    }
    if (origin === 'model') {
      if (name === 'place_order') refused = 'Only the user can place an order, by replying yes to the preview.';
      if (name === 'preview_order') delete args.acknowledge_high_value;
      if (name === 'cancel_order' && !/\b(cancel|radd)\b/i.test(userText)) refused = 'The user did not ask to cancel.';
    }

    emit({ type: 'tool_call', id, name, args });
    let result: ToolResult;
    if (refused) result = { ok: false, data: null, error: { code: 'REFUSED_BY_APP', message: refused } };
    else {
      const res: any = await client.callTool({ name, arguments: args });
      const body = res.structuredContent ?? safeJson(res.content?.[0]?.text);
      result = res.isError
        ? { ok: false, data: null, error: body?.error ?? { code: 'TOOL_ERROR', message: res.content?.[0]?.text ?? 'Tool failed.' } }
        : { ok: true, data: body };
    }
    emit({ type: 'tool_result', id, name, ok: result.ok, summary: summarize(name, result), ms: Date.now() - started });
    return result;
  };

  const turn: Turn = { db, user, state, userText, usage, call, say };
  let mode: 'llm' | 'rules' = 'rules';

  const preview = async (acknowledged = false) => {
    const res = await call('preview_order', acknowledged ? { acknowledge_high_value: true } : {}, 'host');
    if (!res.ok) { say(`${reply ? '\n\n' : ''}${res.error!.message}`); return; }
    const p = res.data;
    emit({ type: 'preview', preview: p });
    const gap = reply ? '\n\n' : '';
    if (p.status === 'needs_high_value_confirmation') {
      state.pending = { kind: 'high_value', total: p.cart.total };
      say(`${gap}This comes to ${rupees(p.cart.total)}, which is above ${rupees(config.highValueThreshold)}. Do you really want an order this large? Reply "yes" to continue.`);
    } else {
      state.pending = { kind: 'place', confirmationId: p.confirmation_id, total: p.cart.total };
      const over = state.constraints.maxTotal && p.cart.total > state.constraints.maxTotal
        ? ` Note: that is above your ${rupees(state.constraints.maxTotal)} limit.` : p.warnings.length ? ` ${p.warnings.join(' ')}` : '';
      say(`${gap}Total ${rupees(p.cart.total)} to ${p.delivery_address}, arriving in about ${p.cart.eta_minutes} min.${over} ` +
        (isHinglish(userText) ? 'Order karne ke liye "yes" bolo.' : 'Reply "yes" to place the order.'));
    }
  };

  try {
    const pending = state.pending;
    state.pending = null; // Any other message cancels the pending confirmation.

    if (pending && isYes(userText)) {
      if (pending.kind === 'high_value') await preview(true);
      else {
        const res = await call('place_order', { confirmation_id: pending.confirmationId }, 'host');
        if (res.ok) {
          emit({ type: 'order', order: res.data });
          say(`Done. Order ${res.data.order_id} is placed with ${res.data.restaurant_name}, ${rupees(res.data.total)}, arriving in about ${res.data.eta_minutes} min.`);
          state.constraints = { allergens: state.constraints.allergens };
          state.suggestion = null;
        } else {
          say(`${res.error!.message} Nothing was ordered.`);
          if (['CART_CHANGED', 'CONFIRMATION_EXPIRED'].includes(res.error!.code)) await preview();
        }
      }
    } else if (pending && isNo(userText)) {
      say("Okay, I haven't ordered anything. Your cart is still there.");
    } else if (state.suggestion && isYes(userText)) {
      const s = state.suggestion;
      state.suggestion = null;
      const res = await call('add_to_cart', { dish_id: s.dishId, quantity: s.qty, replace_cart: true }, 'host');
      if (res.ok) { say(`Added ${s.name}.`); await preview(); }
      else say(res.error!.message);
    } else if (isYes(userText)) {
      const cart = await viewCart(db, user);
      if (cart.items.length) { say('Here is the bill again before I order.'); await preview(); }
      else say('There is nothing waiting for a yes. What would you like to eat?');
    } else {
      const parsed = parse(userText);
      const c = state.constraints;
      const kind = followUp(parsed.text);
      // A fresh request replaces the price, time and diet limits of the previous one. Allergies stay.
      if (!kind && (parsed.dish || parsed.cuisine || parsed.category || parsed.restaurant)) {
        delete c.maxTotal; delete c.maxEta; delete c.diet;
      }
      c.allergens = [...new Set([...c.allergens, ...parsed.allergens])];
      if (parsed.maxTotal) c.maxTotal = parsed.maxTotal;
      if (parsed.maxEta) c.maxEta = parsed.maxEta;
      if (parsed.diet) c.diet = parsed.diet;
      state.suggestion = kind ? state.suggestion : null;

      const before = await viewCart(db, user);
      const snapshot = (v: typeof before) => JSON.stringify(v.items.map((i) => [i.dish_id, i.qty]));
      // A dangling reference is settled by a question, without spending a model call on it.
      const dangling = (kind === 'quantity' || kind === 'swap' || kind === 'remove') && !before.items.length;

      if (dangling) say("Your cart is empty, so I'm not sure which dish you mean. What would you like to order?");
      else if (config.llm && !opts.forceRules) {
        mode = 'llm';
        try {
          await llmPlanner(turn, (await client.listTools()).tools);
        } catch (e) {
          console.error('LLM planner failed:', (e as Error).message);
          if (snapshot(await viewCart(db, user)) === snapshot(before)) {
            mode = 'rules';
            say(reply ? '\n\n' : '');
            await rulesPlanner(turn);
          } else say(' The assistant model stopped responding, but your cart is saved.');
        }
      } else await rulesPlanner(turn);

      const after = await viewCart(db, user);
      const wantsBill = kind === 'cart' || (!!pending && snapshot(after) === snapshot(before) && /\b(order|bill|total)\b/.test(parsed.text) && !kind);
      if (after.items.length && (snapshot(after) !== snapshot(before) || wantsBill)) await preview();
    }
  } catch (e) {
    console.error(e);
    say('Something went wrong on our side. Your cart is safe, so please try again.');
  } finally {
    state.messages.push({ role: 'user', content: userText }, { role: 'assistant', content: reply });
    state.messages = state.messages.slice(-20);
    await saveState(db, userId, state);
    await client.close();
    await server.close();
  }
  emit({ type: 'done', mode, usage, toolCalls });
  return { reply, mode, usage, toolCalls, state };
}

function safeJson(s?: string) { try { return JSON.parse(s ?? ''); } catch { return null; } }
