import { createHash, randomBytes } from 'node:crypto';
import type { Db, Queryable } from './db.ts';
import type { User } from './auth.ts';
import { AppError } from './errors.ts';
import { config } from './config.ts';
import { distanceKm } from './geo.ts';
import { etaFor, getDish, getRestaurant, isOpenNow, type DishRow, type RestaurantRow } from './catalog.ts';
import { blockReason, normalizeAllergens, type Diet } from './safety.ts';
import { sanitizeText } from './sanitize.ts';

const MAX_DELIVERY_KM = 40;
const MAX_QTY = 50;

interface ItemRow extends DishRow { qty: number; added_by: string; guest_diet: Diet | null; guest_allergens: string[]; }
export interface Guest { name: string; diet: Diet; allergens: string[]; }

async function cartRow(q: Queryable, userId: number) {
  await q.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
  // The row lock makes concurrent changes to one user's cart take turns.
  const [c] = await q.query<{ restaurant_id: string | null; exclude_allergens: string[]; group_code: string | null }>(
    'SELECT restaurant_id, exclude_allergens, group_code FROM carts WHERE user_id=$1 FOR UPDATE', [userId]);
  return c;
}
const itemRows = (q: Queryable, userId: number) => q.query<ItemRow>(
  `SELECT d.*, c.qty, c.added_by, c.guest_diet, c.guest_allergens FROM cart_items c JOIN dishes d ON d.id=c.dish_id
   WHERE c.user_id=$1 ORDER BY c.id`, [userId]);

/** A friend's dish follows the friend's rules. Everything else follows the account holder's. */
const rulesFor = (user: User, extra: string[], item: { added_by: string; guest_diet: Diet | null; guest_allergens: string[] }) =>
  item.added_by
    ? { diet: item.guest_diet ?? 'nonveg', allergens: item.guest_allergens }
    : { diet: user.diet, allergens: [...new Set([...user.allergens, ...extra])] };

async function view(q: Queryable, user: User) {
  const c = await cartRow(q, user.id);
  const items = await itemRows(q, user.id);
  const r: RestaurantRow | null = items.length && c.restaurant_id ? await getRestaurant(q, c.restaurant_id) : null;
  const lines = items.map((i) => ({
    dish_id: i.id, name: sanitizeText(i.name), qty: i.qty, unit_price: i.price, line_total: i.price * i.qty,
    veg_type: i.veg_type, spice_level: i.spice_level, allergens: i.allergens, added_by: i.added_by || null,
  }));
  const subtotal = lines.reduce((s, l) => s + l.line_total, 0);
  return {
    restaurant_id: r?.id ?? null, restaurant_name: r ? sanitizeText(r.name) : null, items: lines,
    item_count: lines.reduce((s, l) => s + l.qty, 0), subtotal, delivery_fee: 0, total: subtotal,
    eta_minutes: r ? etaFor(user, r, Math.max(...items.map((i) => i.prep_minutes))) : null,
    exclude_allergens: c.exclude_allergens, over_budget: subtotal > user.budget, budget: user.budget,
  };
}
export type CartView = Awaited<ReturnType<typeof view>>;

export const viewCart = (db: Db, user: User) => db.tx((q) => view(q, user));

export interface AddInput {
  dish_id: string; quantity?: number; mode?: 'add' | 'set'; replace_cart?: boolean;
  exclude_allergens?: string[]; guest?: Guest;
}

/** The only way anything gets into a cart, so this is where the guardrails live. */
export async function addToCart(db: Db, user: User, input: AddInput): Promise<CartView> {
  const mode = input.mode ?? 'add';
  const qty = input.quantity ?? 1;
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY || (mode === 'add' && qty === 0))
    throw new AppError('BAD_QUANTITY', `Quantity must be between 1 and ${MAX_QTY} (0 with mode "set" removes).`);
  return db.tx(async (q) => {
    const c = await cartRow(q, user.id);
    const addedBy = input.guest?.name ?? '';
    const extra = [...new Set([...c.exclude_allergens, ...normalizeAllergens(input.exclude_allergens)])];
    const dish = await getDish(q, input.dish_id);

    if (mode === 'set' && qty === 0) {
      await q.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2 AND added_by=$3', [user.id, dish.id, addedBy]);
      const [{ n }] = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM cart_items WHERE user_id=$1', [user.id]);
      if (!n) await q.query(`UPDATE carts SET restaurant_id=NULL, exclude_allergens='{}' WHERE user_id=$1`, [user.id]);
      return view(q, user);
    }

    const r = await getRestaurant(q, dish.restaurant_id);
    if (!isOpenNow(r)) throw new AppError('RESTAURANT_CLOSED', `${r.name} is closed and can't take orders.`, 409);
    if (distanceKm(user, r) > MAX_DELIVERY_KM)
      throw new AppError('OUT_OF_DELIVERY_AREA', `${r.name} is in ${r.city} and can't deliver to ${user.city}.`, 409);
    const guestRules = { added_by: addedBy, guest_diet: input.guest?.diet ?? null, guest_allergens: normalizeAllergens(input.guest?.allergens) };
    const rules = rulesFor(user, extra, guestRules);
    const block = blockReason(dish, rules.diet, rules.allergens);
    if (block) throw new AppError(block.code === 'ALLERGEN' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
      `Not added: ${dish.name} ${block.message}.`, 409, { dish_id: dish.id });

    if (c.restaurant_id && c.restaurant_id !== r.id) {
      if (!input.replace_cart || addedBy)
        throw new AppError('DIFFERENT_RESTAURANT',
          'The cart has items from another restaurant. Pass replace_cart: true to start a new cart.', 409);
      await q.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    }
    // An exclusion asked for now also applies to what is already in the cart.
    for (const i of await itemRows(q, user.id)) {
      const theirs = rulesFor(user, extra, i);
      const bad = blockReason(i, theirs.diet, theirs.allergens);
      if (bad) await q.query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2 AND added_by=$3', [user.id, i.id, i.added_by]);
    }
    await q.query('UPDATE carts SET restaurant_id=$2, exclude_allergens=$3 WHERE user_id=$1', [user.id, r.id, extra]);
    const [old] = await q.query<{ qty: number }>('SELECT qty FROM cart_items WHERE user_id=$1 AND dish_id=$2 AND added_by=$3',
      [user.id, dish.id, addedBy]);
    const next = mode === 'add' ? (old?.qty ?? 0) + qty : qty;
    if (next > MAX_QTY) throw new AppError('BAD_QUANTITY', `At most ${MAX_QTY} of one dish.`);
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, qty, added_by, guest_diet, guest_allergens) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET qty=$3, guest_diet=$5, guest_allergens=$6`,
      [user.id, dish.id, next, addedBy, guestRules.guest_diet, guestRules.guest_allergens]);
    return view(q, user);
  });
}

export async function clearCart(db: Db, userId: number) {
  await db.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  await db.query(`UPDATE carts SET restaurant_id=NULL, exclude_allergens='{}' WHERE user_id=$1`, [userId]);
}

/** Everything a confirmation stands for. If any of it changes, the confirmation dies. */
const fingerprint = (user: User, cart: CartView) => createHash('sha256').update(JSON.stringify([
  cart.restaurant_id, cart.items.map((i) => [i.dish_id, i.qty, i.unit_price, i.added_by]),
  user.address, user.city, user.diet, [...user.allergens].sort(),
])).digest('hex');

/** Re-checks the whole cart against the profile as it is now. */
async function validate(q: Queryable, user: User): Promise<CartView> {
  const c = await cartRow(q, user.id);
  const items = await itemRows(q, user.id);
  if (!items.length) throw new AppError('EMPTY_CART', 'The cart is empty.', 409);
  const r = await getRestaurant(q, c.restaurant_id!);
  if (!isOpenNow(r)) throw new AppError('RESTAURANT_CLOSED', `${r.name} is closed and can't take orders.`, 409);
  if (distanceKm(user, r) > MAX_DELIVERY_KM)
    throw new AppError('OUT_OF_DELIVERY_AREA', `${r.name} can't deliver to ${user.city}.`, 409);
  for (const i of items) {
    const rules = rulesFor(user, c.exclude_allergens, i);
    const block = blockReason(i, rules.diet, rules.allergens);
    if (block) throw new AppError(block.code === 'ALLERGEN' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
      `${i.name} ${block.message}. Remove it from the cart first.`, 409, { dish_id: i.id });
  }
  return view(q, user);
}

export async function previewOrder(db: Db, user: User, opts: { acknowledge_high_value?: boolean } = {}) {
  return db.tx(async (q) => {
    const cart = await validate(q, user);
    const warnings: string[] = [];
    if (cart.over_budget) warnings.push(`Total ₹${cart.total} is above your usual budget of ₹${user.budget}.`);
    for (const i of cart.items.filter((x) => x.added_by)) {
      const hit = i.allergens.filter((a) => user.allergens.includes(a));
      if (hit.length) warnings.push(`${i.name}, added by ${i.added_by}, contains ${hit.join(', ').replace(/_/g, ' ')}, which you are allergic to.`);
    }
    const base = { cart, delivery_address: user.address, warnings, requires_user_confirmation: true };
    if (cart.total > config.highValueThreshold && !opts.acknowledge_high_value) {
      return {
        ...base, status: 'needs_high_value_confirmation' as const, confirmation_id: null, expires_at: null,
        message: `This order is ₹${cart.total}, above ₹${config.highValueThreshold}. Ask the user to confirm the amount, ` +
          'then call preview_order again with acknowledge_high_value: true.',
      };
    }
    const id = `cnf_${randomBytes(16).toString('base64url')}`;
    const [{ expires_at }] = await q.query<{ expires_at: Date }>(
      `INSERT INTO confirmations (id, user_id, cart_hash, total, expires_at)
       VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5)) RETURNING expires_at`,
      [id, user.id, fingerprint(user, cart), cart.total, config.confirmationTtlSeconds]);
    return {
      ...base, status: 'ready' as const, confirmation_id: id, expires_at: new Date(expires_at).toISOString(),
      message: 'Show this preview to the user. Call place_order only after they say yes.',
    };
  });
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

export async function placeOrder(db: Db, user: User, confirmationId: string) {
  return db.tx(async (q) => {
    const [conf] = await q.query<{ cart_hash: string; used_at: Date | null; expired: boolean }>(
      `SELECT cart_hash, used_at, expires_at <= now() AS expired FROM confirmations
       WHERE id=$1 AND user_id=$2 FOR UPDATE`, [confirmationId, user.id]);
    if (!conf) throw new AppError('INVALID_CONFIRMATION', 'Unknown confirmation id. Call preview_order first.', 409);
    if (conf.used_at) throw new AppError('CONFIRMATION_USED', 'This confirmation id was already used.', 409);
    if (conf.expired) throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation expired. Call preview_order again.', 409);
    const cart = await validate(q, user);
    if (fingerprint(user, cart) !== conf.cart_hash)
      throw new AppError('CART_CHANGED', 'The cart or profile changed after the preview. Call preview_order again.', 409);

    await q.query('UPDATE confirmations SET used_at=now() WHERE id=$1', [confirmationId]);
    const orderId = `ORD-${randomBytes(5).toString('hex').toUpperCase()}`;
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, total, address, eta_minutes, confirmation_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [orderId, user.id, cart.restaurant_id, cart.total, user.address, cart.eta_minutes, confirmationId]);
    for (const i of cart.items)
      await q.query('INSERT INTO order_items (order_id, dish_id, name, price, qty, added_by) VALUES ($1,$2,$3,$4,$5,$6)',
        [orderId, i.dish_id, i.name, i.unit_price, i.qty, i.added_by ?? '']);
    await q.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    await q.query(`UPDATE carts SET restaurant_id=NULL, exclude_allergens='{}', group_code=NULL WHERE user_id=$1`, [user.id]);
    return {
      order_id: orderId, status: 'PLACED' as const, restaurant_name: cart.restaurant_name!, total: cart.total,
      eta_minutes: cart.eta_minutes!, delivery_address: user.address,
    };
  });
}
