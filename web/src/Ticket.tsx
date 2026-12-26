import { useState } from 'react';
import { api, inr, type Cart } from './api';
import { ErrorLine, VegMark } from './ui';

/** The live cart, drawn as the slip a kitchen prints. */
export function Ticket({ cart, onCart, onCheckout, busy }: { cart: Cart | null; onCart: (c: Cart) => void; onCheckout: () => void; busy: boolean }) {
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const act = async (path: string, body: unknown) => {
    setError('');
    try { onCart(await api<Cart>(path, body)); } catch (e) { setError((e as Error).message); }
  };
  const link = cart?.group_code ? `${location.origin}/join/${cart.group_code}` : '';
  return (
    <aside className="ticket" aria-label="Your cart">
      <header>
        <h2>{cart?.restaurant_name ?? 'Your order'}</h2>
        {cart?.eta_minutes != null && <p>Arrives in about {cart.eta_minutes} min</p>}
      </header>
      {!cart?.items.length ? <p className="ticket-empty">Nothing here yet. Ask Genie for a dish, or pick one from Browse.</p> : (
        <>
          <ul>{cart.items.map((i) => (
            <li key={i.dish_id + i.added_by}>
              <VegMark type={i.veg_type} />
              <div className="name">{i.name}{i.added_by && <small>added by {i.added_by}</small>}</div>
              {i.added_by ? (
                <button className="link" onClick={() => act('/cart/remove', { dish_id: i.dish_id, added_by: i.added_by })}>Remove {i.qty}</button>
              ) : (
                <div className="stepper">
                  <button aria-label={`One less ${i.name}`} onClick={() => act('/cart/items', { dish_id: i.dish_id, quantity: i.qty - 1, mode: 'set' })}>−</button>
                  <span>{i.qty}</span>
                  <button aria-label={`One more ${i.name}`} onClick={() => act('/cart/items', { dish_id: i.dish_id, quantity: i.qty + 1, mode: 'set' })}>+</button>
                </div>
              )}
              <b>{inr(i.line_total)}</b>
            </li>
          ))}</ul>
          <dl>
            <div><dt>Delivery</dt><dd>Free</dd></div>
            <div className="total"><dt>Total</dt><dd>{inr(cart.total)}</dd></div>
          </dl>
          {cart.over_budget && <p className="warn">Above your usual {inr(cart.budget)}.</p>}
          {!!cart.exclude_allergens.length && <p className="warn">Also avoiding {cart.exclude_allergens.join(', ').replace(/_/g, ' ')} for this order.</p>}
          <button className="primary wide" onClick={onCheckout} disabled={busy}>Review order</button>
          {link ? (
            <div className="share">
              <p>Friends can add dishes with this link:</p>
              <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Group order link" />
              <button onClick={() => { void navigator.clipboard.writeText(link); setCopied(true); }}>{copied ? 'Link copied' : 'Copy link'}</button>
            </div>
          ) : <button className="link" onClick={() => act('/cart/group', {})}>Order as a group</button>}
        </>
      )}
      <ErrorLine text={error} />
    </aside>
  );
}
