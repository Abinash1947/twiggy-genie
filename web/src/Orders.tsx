import { useEffect, useState } from 'react';
import { api, inr, nice, type Order } from './api';
import { ErrorLine } from './ui';

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function Orders() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState('');
  const load = () => api('/orders').then((d) => setOrders(d.orders)).catch((e) => setError(e.message));
  useEffect(() => { void load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, []);
  const cancel = async (id: string) => { setError(''); try { await api(`/orders/${id}/cancel`, {}); } catch (e) { setError((e as Error).message); } void load(); };
  return (
    <main className="page narrow">
      <h1>Your orders</h1>
      <ErrorLine text={error} />
      {orders === null ? <p>Loading orders…</p> : !orders.length ? <p>No orders yet. Your first one will show up here with live tracking.</p> : orders.map((o) => (
        <article key={o.order_id} className="order">
          <header><h2>{o.restaurant_name}</h2><b>{inr(o.total)}</b></header>
          <p>{o.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}</p>
          <p className="muted">{o.order_id}, {new Date(o.placed_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
          {o.status === 'CANCELLED' ? <p className="warn">Cancelled</p> : (
            <ol className="steps">{STEPS.map((s, i) => <li key={s} className={i <= STEPS.indexOf(o.status) ? 'done' : ''} aria-current={s === o.status ? 'step' : undefined}>{nice(s)}</li>)}</ol>
          )}
          {o.can_cancel && <button onClick={() => cancel(o.order_id)}>Cancel order</button>}
        </article>
      ))}
    </main>
  );
}
