import type { Db } from './db.ts';
import type { User } from './auth.ts';
import { AppError } from './errors.ts';
import { config } from './config.ts';

export const STEPS = [
  { status: 'PLACED', at: 0 }, { status: 'ACCEPTED', at: 20 }, { status: 'PREPARING', at: 60 },
  { status: 'OUT_FOR_DELIVERY', at: 120 }, { status: 'DELIVERED', at: 240 },
] as const;
export type Status = (typeof STEPS)[number]['status'] | 'CANCELLED';

/**
 * The simulator derives status from the time since the order was placed. There is no timer to
 * lose on a restart or a sleeping host, and every server instance agrees on the answer.
 */
export function statusAt(placedAt: Date, now = new Date()) {
  const t = ((now.getTime() - placedAt.getTime()) / 1000) * config.simSpeed;
  const reached = STEPS.filter((s) => t >= s.at || s.at === 0);
  return {
    status: reached[reached.length - 1].status as Status,
    history: reached.map((s) => ({ status: s.status as Status, at: new Date(placedAt.getTime() + (s.at * 1000) / config.simSpeed).toISOString() })),
  };
}

interface OrderRow {
  id: string; restaurant_id: string; restaurant_name: string; total: number; address: string;
  eta_minutes: number; placed_at: Date; cancelled_at: Date | null;
}

async function shape(db: Db, o: OrderRow) {
  const items = await db.query<{ dish_id: string; name: string; price: number; qty: number; added_by: string }>(
    'SELECT dish_id, name, price, qty, added_by FROM order_items WHERE order_id=$1 ORDER BY id', [o.id]);
  const placed = new Date(o.placed_at);
  const sim = statusAt(placed, o.cancelled_at ? new Date(o.cancelled_at) : new Date());
  const status: Status = o.cancelled_at ? 'CANCELLED' : sim.status;
  const history = o.cancelled_at ? [...sim.history, { status, at: new Date(o.cancelled_at).toISOString() }] : sim.history;
  return {
    order_id: o.id, status, history, restaurant_id: o.restaurant_id, restaurant_name: o.restaurant_name,
    items: items.map(({ added_by, ...i }) => ({ ...i, added_by: added_by || null })), total: o.total,
    delivery_address: o.address, eta_minutes: o.eta_minutes, placed_at: placed.toISOString(),
    can_cancel: status === 'PLACED' || status === 'ACCEPTED',
  };
}
export type OrderView = Awaited<ReturnType<typeof shape>>;

const SELECT = `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id`;

export async function listOrders(db: Db, user: User, limit = 20) {
  const rows = await db.query<OrderRow>(`${SELECT} WHERE o.user_id=$1 ORDER BY o.placed_at DESC LIMIT $2`, [user.id, limit]);
  return Promise.all(rows.map((r) => shape(db, r)));
}

/** Without an id this returns the latest order. Other users' orders look like they don't exist. */
export async function trackOrder(db: Db, user: User, orderId?: string) {
  const [row] = await db.query<OrderRow>(
    `${SELECT} WHERE o.user_id=$1 AND ($2::text IS NULL OR o.id=$2) ORDER BY o.placed_at DESC LIMIT 1`, [user.id, orderId ?? null]);
  if (!row) throw new AppError('ORDER_NOT_FOUND', orderId ? `No order ${orderId}.` : 'You have no orders yet.', 404);
  return shape(db, row);
}

export async function cancelOrder(db: Db, user: User, orderId?: string) {
  const order = await trackOrder(db, user, orderId);
  if (order.status === 'CANCELLED') return order;
  if (!order.can_cancel)
    throw new AppError('TOO_LATE_TO_CANCEL', `Order ${order.order_id} is ${order.status.replace(/_/g, ' ').toLowerCase()} and can't be cancelled.`, 409);
  await db.query('UPDATE orders SET cancelled_at=now() WHERE id=$1 AND user_id=$2', [order.order_id, user.id]);
  return trackOrder(db, user, order.order_id);
}

/** Preference memory: what this person orders again and again. */
export async function usuals(db: Db, user: User) {
  return db.query<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number; typical_qty: number }>(
    `SELECT i.dish_id, i.name, o.restaurant_id, r.name AS restaurant_name, count(*)::int AS times,
            round(avg(i.qty))::int AS typical_qty
     FROM order_items i JOIN orders o ON o.id=i.order_id JOIN restaurants r ON r.id=o.restaurant_id
     WHERE o.user_id=$1 AND o.cancelled_at IS NULL AND i.added_by=''
     GROUP BY i.dish_id, i.name, o.restaurant_id, r.name ORDER BY times DESC, max(o.placed_at) DESC LIMIT 5`, [user.id]);
}
