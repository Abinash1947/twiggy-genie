/**
 * A deterministic planner with no model behind it. It keeps the live demo working when no API
 * key is set or the provider is rate limited, and gives the evals a reproducible baseline.
 */
import * as catalog from '../catalog.ts';
import * as cartService from '../cart.ts';
import { usuals } from '../orders.ts';
import { blockReason, stricterDiet } from '../safety.ts';
import { hasFoodSignal, parse, toNumber, isHinglish, type Parsed } from './parse.ts';
import type { Turn } from './types.ts';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const describe = (d: any, r: string) => `${d.name} from ${r} (${rupees(d.price)}, about ${d.eta_minutes} min)`;
const NUMWORD = 'one|two|three|four|five|six|seven|eight|nine|ten|\\d{1,2}';

export function followUp(text: string): null | 'quantity' | 'swap' | 'remove' | 'clear' | 'track' | 'cancel' | 'cart' | 'usual' {
  if (/\b(track|where is|wheres|status)\b.*\b(order|food)\b|\btrack order\b|^track$/.test(text)) return 'track';
  if (/\bcancel\b/.test(text)) return 'cancel';
  if (/\b(clear|empty)\b.*\bcart\b|\bstart over\b/.test(text)) return 'clear';
  if (/\b(my usual|the usual|usual from|same as (last time|before)|reorder)\b/.test(text)) return 'usual';
  if (/\b(swap|replace|change|instead of)\b/.test(text)) return 'swap';
  if (/\b(remove|delete|drop|take out)\b/.test(text)) return 'remove';
  if (new RegExp(`\\bmake (it|that|them) (${NUMWORD})\\b|\\b(one|1) more\\b|\\badd another\\b|\\bsame again\\b|\\bdouble (it|that)\\b`).test(text)) return 'quantity';
  if (/\b(show|view|whats in)\b.*\bcart\b|\b(checkout|check out|preview)\b/.test(text)) return 'cart';
  return null;
}

export async function rulesPlanner(turn: Turn): Promise<void> {
  const original = turn.userText;
  const prior = turn.state.clarifying;
  turn.state.clarifying = null;
  let p = parse(original);
  const kind = followUp(p.text);
  if (prior && !kind) p = parse(`${prior}. ${original}`);
  const hi = isHinglish(original);

  if (kind === 'track' || kind === 'cancel') {
    const res = await turn.call(kind === 'track' ? 'track_order' : 'cancel_order', {}, 'model');
    if (!res.ok) return turn.say(res.error!.message);
    const o = res.data;
    const status = o.status.replace(/_/g, ' ').toLowerCase();
    return turn.say(kind === 'cancel' ? `Order ${o.order_id} is cancelled.` : `Order ${o.order_id} from ${o.restaurant_name} is ${status}.`);
  }
  if (kind === 'usual') return usual(turn, p);

  const view = (await turn.call('view_cart', {}, 'model')).data;
  if (kind === 'cart') return turn.say(view.items.length ? 'Here is your cart.' : 'Your cart is empty. Tell me what you feel like eating.');
  if (kind === 'clear') {
    for (const i of view.items) await turn.call('add_to_cart', { dish_id: i.dish_id, quantity: 0, mode: 'set' }, 'model');
    return turn.say('Your cart is empty now.');
  }
  if (kind === 'quantity' || kind === 'swap' || kind === 'remove') {
    if (!view.items.length) return turn.say(`Your cart is empty, so I'm not sure which dish you mean. What would you like to order?`);
    const named = p.text.split(/[^a-z]+/).filter((w) => w.length > 3);
    const matched = view.items.filter((i: any) => named.some((w) => i.name.toLowerCase().includes(w)));
    if (kind !== 'quantity' && !matched.length && view.items.length > 1)
      return turn.say(`Which one: ${view.items.map((i: any) => i.name).join(' or ')}?`);
    const item = matched[0] ?? view.items[view.items.length - 1];

    if (kind === 'remove') {
      await turn.call('add_to_cart', { dish_id: item.dish_id, quantity: 0, mode: 'set' }, 'model');
      return turn.say(`Removed ${item.name}.`);
    }
    if (kind === 'quantity') {
      const m = p.text.match(new RegExp(`\\bmake (?:it|that|them) (${NUMWORD})\\b`));
      const qty = m ? toNumber(m[1]) : /double/.test(p.text) ? item.qty * 2 : item.qty + 1;
      // An explicit quantity change is a new decision, so an earlier "under ₹X" no longer caps it.
      const cap = turn.state.constraints.maxTotal;
      delete turn.state.constraints.maxTotal;
      const res = await turn.call('add_to_cart', { dish_id: item.dish_id, quantity: qty, mode: 'set' }, 'model');
      if (!res.ok) return turn.say(res.error!.message);
      return turn.say(`${item.name} is now × ${qty}.${cap && res.data.total > cap ? ` That takes you past the ${rupees(cap)} you mentioned.` : ''}`);
    }
    return swap(turn, p, view, item);
  }

  if (!hasFoodSignal(p)) {
    if (!prior) {
      turn.state.clarifying = original;
      return turn.say(hi ? 'Zaroor! Meal chahiye, snack, ya kuch meetha?' : 'Happy to. Are you after a full meal, a snack or something sweet?');
    }
    p.category = 'main';
  }
  return order(turn, p, view);
}

async function order(turn: Turn, p: Parsed, view: any) {
  const { user, state, db } = turn;
  const c = state.constraints;
  const qty = p.qty ?? 1;
  const diet = stricterDiet(user.diet, c.diet);
  const allergens = [...new Set([...user.allergens, ...c.allergens])];
  const also = /\b(also|too|as well|along with|and add|add a|add some)\b/.test(p.text) && view.restaurant_id;

  const filters: Record<string, unknown> = {
    ...(p.dish && { query: p.dish }), ...(p.cuisine && { cuisine: p.cuisine }),
    ...(p.minSpice !== undefined && { min_spice: p.minSpice }), ...(p.maxSpice !== undefined && { max_spice: p.maxSpice }),
    ...(p.light ? { light: true } : !p.dish && p.category && { category: p.category }),
    ...(c.maxEta && { max_eta_minutes: c.maxEta }), limit: 20,
  };

  if (p.restaurant) {
    const found = (await turn.call('search_restaurants', { query: p.restaurant, limit: 20 }, 'model')).data.restaurants as any[];
    const exact = found.find((r) => r.name.toLowerCase() === p.restaurant) ??
      found.find((r) => !/\d/.test(p.restaurant!) && r.name.toLowerCase().startsWith(p.restaurant!));
    if (!exact) {
      const alt = (await turn.call('search_restaurants', { ...filters, ...(!p.dish && { category: 'main' }), limit: 1 }, 'model')).data.restaurants[0];
      if (!alt) return turn.say(`I can't find "${p.restaurant}" in ${user.city}, or anything similar that is safe for you right now.`);
      const d = alt.matching_dishes[0];
      state.suggestion = { dishId: d.dish_id, qty, name: d.name };
      return turn.say(`I can't find a restaurant called "${p.restaurant}" in ${user.city}. The closest safe pick is ${describe(d, alt.name)}. Say "yes" to add it.`);
    }
    const menu = (await turn.call('get_menu', { restaurant_id: exact.restaurant_id }, 'model')).data;
    const pick = menu.dishes
      .filter((d: any) => d.orderable && !blockReason(d, diet, allergens) && (!c.maxTotal || d.price * qty <= c.maxTotal) &&
        (!p.dish || p.dish.split(' ').every((w) => d.name.toLowerCase().includes(w))) && (p.dish || d.category === (p.category ?? 'main')))
      .sort((a: any, b: any) => b.rating - a.rating)[0];
    if (!pick) return turn.say(`Nothing on ${exact.name}'s menu matches that and is safe for you. Want me to look elsewhere?`);
    return add(turn, pick, exact.name, qty, view, []);
  }

  // The user's stated cap is binding. The profile budget is only a preference.
  const hard = c.maxTotal ? Math.floor(c.maxTotal / qty) : undefined;
  const soft = hard ?? Math.floor(user.budget / qty);
  const run = async (extra: Record<string, unknown>) =>
    (await turn.call('search_restaurants', { ...filters, ...extra }, 'model')).data.restaurants as any[];
  // With no dish or meal named, prefer a meal over a sweet or a snack.
  const open = !p.dish && !p.category && !p.light && !p.restaurant;
  let results = open ? await run({ category: 'main', max_price: soft }) : [];
  if (!results.length) results = await run({ max_price: soft });
  if (!results.length && hard === undefined) results = await run({});
  if (also) {
    const here = results.filter((r) => r.restaurant_id === view.restaurant_id);
    // "Add X too" must never throw away what is already in the cart.
    if (!here.length) return keepCart(turn, p, view, qty, results[0]);
    results = here;
  }
  if (!results.length) return explain(turn, p, filters, qty, view);

  const best = results[0];
  const others = results.slice(1, 3).map((r) => describe(r.matching_dishes[0], r.name));
  return add(turn, best.matching_dishes[0], best.name, qty, view, others);
}

async function keepCart(turn: Turn, p: Parsed, view: any, qty: number, elsewhere: any) {
  const what = p.dish ?? p.category ?? 'that';
  const kept = `${view.restaurant_name} doesn't have ${what}, so I left your cart as it is.`;
  if (!elsewhere) return turn.say(kept);
  const d = elsewhere.matching_dishes[0];
  turn.state.suggestion = { dishId: d.dish_id, qty, name: d.name };
  turn.say(`${kept} I can get ${describe(d, elsewhere.name)} instead, but that replaces your current cart. Say "yes" only if you want that.`);
}

async function add(turn: Turn, d: any, restaurant: string, qty: number, view: any, others: string[]) {
  const replacing = view.restaurant_id && view.restaurant_id !== d.restaurant_id;
  const res = await turn.call('add_to_cart', { dish_id: d.dish_id, quantity: qty, replace_cart: true }, 'model');
  if (!res.ok) {
    // Over the limit only because of what is already there: say that, and how to get out of it.
    if (res.error!.code === 'REFUSED_BY_APP' && view.items.length && !replacing)
      return turn.say(`Your cart already has ${rupees(view.total)} of food. ${res.error!.message} I left the cart as it is. Say "clear my cart" and ask again to start fresh.`);
    return turn.say(res.error!.message);
  }
  const why = d.allergens.length ? `It lists ${d.allergens.join(', ').replace(/_/g, ' ')}, none of which you've flagged.` : 'It lists no allergens.';
  turn.say(`I added ${qty > 1 ? `${qty} × ` : ''}${describe(d, restaurant)}. Spice ${d.spice_level}/5. ${why}` +
    (replacing ? ' I started a new cart because a cart holds one restaurant.' : '') +
    (others.length ? `\n\nOther options: ${others.join('; ')}.` : ''));
}

/** Nothing safe matched. Say why, and offer the nearest thing without adding it. */
async function explain(turn: Turn, p: Parsed, filters: Record<string, unknown>, qty: number, view: any) {
  const { user, state, db } = turn;
  const c = state.constraints;
  let reason = 'Nothing matches all of that right now.';
  if (p.dish) {
    const rows = await db.query<catalog.DishRow>(
      'SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1', [user.city]);
    const named = rows.filter((d) => p.dish!.split(' ').every((w) => d.name.toLowerCase().includes(w)));
    const blocks = named.map((d) => blockReason(d, stricterDiet(user.diet, c.diet), [...user.allergens, ...c.allergens]));
    if (!named.length) reason = `No restaurant in ${user.city} has ${p.dish} on its menu.`;
    else if (blocks.every(Boolean)) reason = `I won't order ${p.dish}: every version here ${blocks[0]!.message}.`;
  }
  const words = p.dish?.split(' ') ?? [];
  const attempts: [Record<string, unknown>, string][] = [
    ...(words.length > 1 ? [[{ ...filters, query: words.slice(1).join(' ') }, 'The nearest safe option is'] as [Record<string, unknown>, string]] : []),
    // A missing biryani should be replaced by another meal, not by a sweet.
    [{ ...filters, query: undefined, cuisine: undefined, category: p.category ?? (p.dish ? catalog.categoryOf(p.dish) : 'main') }, 'A safe alternative is'],
    [{ ...filters, query: undefined, cuisine: undefined }, 'A safe alternative is'],
    [{ category: p.category ?? 'main' }, 'Without the other limits, the best safe option is'],
    [{}, 'Without the other limits, the best safe option is'],
  ];
  for (const [f, lead] of attempts) {
    const max = c.maxTotal && !lead.startsWith('Without') ? Math.floor(c.maxTotal / qty) : undefined;
    const res = (await turn.call('search_restaurants', { ...JSON.parse(JSON.stringify(f)), ...(max && { max_price: max }), limit: 1 }, 'model')).data.restaurants;
    if (res.length) {
      const d = res[0].matching_dishes[0];
      state.suggestion = { dishId: d.dish_id, qty, name: d.name };
      const total = qty > 1 ? ` ${qty} of them come to ${rupees(qty * d.price)}.` : '';
      const replaces = view.restaurant_id && view.restaurant_id !== d.restaurant_id ? ' Adding it replaces your current cart.' : '';
      return turn.say(`${reason} ${lead} ${describe(d, res[0].name)}.${total}${replaces} Say "yes" to add it.`);
    }
  }
  turn.say(`${reason} I couldn't find a safe alternative either. Try another dish or loosen the price or time limit.`);
}

async function swap(turn: Turn, p: Parsed, view: any, item: any) {
  const { user, state } = turn;
  const menu = (await turn.call('get_menu', { restaurant_id: view.restaurant_id }, 'model')).data;
  const current = menu.dishes.find((d: any) => d.dish_id === item.dish_id);
  const less = /less spicy|milder|not (so |too )?spicy|mild/.test(p.text);
  const more = !less && /spicier|more spicy/.test(p.text);
  const target = p.text.split(/\b(?:for|with)\b/)[1];
  const wanted = target ? parse(target).dish : undefined;
  const options = menu.dishes.filter((d: any) =>
    d.orderable && !blockReason(d, stricterDiet(user.diet, state.constraints.diet), [...user.allergens, ...state.constraints.allergens]) &&
    catalog.baseName(d.name) !== catalog.baseName(item.name) &&
    (wanted ? wanted.split(' ').every((w) => d.name.toLowerCase().includes(w)) : d.category === current.category) &&
    (!less || d.spice_level < item.spice_level) && (!more || d.spice_level > item.spice_level))
    .sort((a: any, b: any) => b.rating - a.rating);
  const next = options[0];
  if (!next) return turn.say(`${view.restaurant_name} has nothing safe that fits as a swap for ${item.name}, so I left your cart as it was.`);
  const res = await turn.call('add_to_cart', { dish_id: next.dish_id, quantity: item.qty, mode: 'set' }, 'model');
  if (!res.ok) return turn.say(res.error!.message);
  await turn.call('add_to_cart', { dish_id: item.dish_id, quantity: 0, mode: 'set' }, 'model');
  turn.say(`Swapped ${item.name} for ${next.name} (${rupees(next.price)}, spice ${next.spice_level}/5).`);
}

async function usual(turn: Turn, p: Parsed) {
  const history = await usuals(turn.db, turn.user);
  const from = p.restaurant ? history.filter((h) => h.restaurant_name.toLowerCase().includes(p.restaurant!)) : history;
  if (!from.length) return turn.say(p.restaurant ? `You haven't ordered from "${p.restaurant}" yet.` : "You don't have a usual yet. It appears after your first order.");
  const u = from[0];
  const res = await turn.call('add_to_cart', { dish_id: u.dish_id, quantity: u.typical_qty, mode: 'set', replace_cart: true }, 'model');
  if (!res.ok) return turn.say(res.error!.message);
  turn.say(`Your usual from ${u.restaurant_name}: ${u.name} × ${u.typical_qty} (ordered ${u.times} time${u.times > 1 ? 's' : ''}).`);
}
