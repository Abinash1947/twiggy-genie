import { useEffect, useState } from 'react';
import { api, inr, type Cart } from './api';
import { ErrorLine, Spice, VegMark } from './ui';

export function Browse() {
  const [filters, setFilters] = useState({ query: '', cuisine: '', veg_only: false, max_price: '', min_rating: '', max_eta_minutes: '' });
  const [list, setList] = useState<any[] | null>(null);
  const [menu, setMenu] = useState<any>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(Object.entries(filters).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
      q.set('limit', '30');
      api(`/restaurants?${q}`).then((d) => { setList(d.restaurants); setError(''); }).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [filters]);

  const set = (k: string, v: string | boolean) => setFilters((f) => ({ ...f, [k]: v }));
  const add = async (dishId: string, replace = false) => {
    setError(''); setNote('');
    try {
      const c = await api<Cart>('/cart/items', { dish_id: dishId, quantity: 1, replace_cart: replace });
      setNote(`Added. ${c.item_count} in your cart, ${inr(c.total)}.`);
    } catch (e) {
      const message = (e as Error).message;
      if (message.includes('another restaurant') && confirm('Your cart has food from another restaurant. Start a new cart?')) return add(dishId, true);
      setError(message);
    }
  };
  const open = (id: string) => api(`/restaurants/${id}/menu`).then((m) => { setMenu(m); setNote(''); setError(''); window.scrollTo(0, 0); }).catch((e) => setError(e.message));

  if (menu) return (
    <main className="page">
      <button className="link" onClick={() => setMenu(null)}>Back to restaurants</button>
      <h1>{menu.restaurant.name}</h1>
      <p>{menu.restaurant.cuisine}, rated {menu.restaurant.rating}. {menu.restaurant.description}{!menu.restaurant.is_open && ' Closed right now.'}</p>
      <p role="status" className="toast">{note}</p><ErrorLine text={error} />
      <ul className="menu">{menu.dishes.map((d: any) => (
        <li key={d.dish_id} className={d.orderable ? '' : 'blocked'}>
          <VegMark type={d.veg_type} />
          <div><h3>{d.name}</h3><p>{inr(d.price)}, rated {d.rating}, about {d.eta_minutes} min <Spice level={d.spice_level} /></p>
            <p className="allergens">{d.allergens.length ? `Has ${d.allergens.join(', ').replace(/_/g, ' ')}` : 'No listed allergens'}{d.blocked_reason && `. Not for you: ${d.blocked_reason}`}</p></div>
          <button disabled={!d.orderable} onClick={() => add(d.dish_id)}>Add</button>
        </li>
      ))}</ul>
    </main>
  );

  return (
    <main className="page">
      <h1>Restaurants near you</h1>
      <div className="filters">
        <label>Search<input value={filters.query} onChange={(e) => set('query', e.target.value)} placeholder="Dish or restaurant" /></label>
        <label>Cuisine<select value={filters.cuisine} onChange={(e) => set('cuisine', e.target.value)}><option value="">Any</option>
          {['South Indian', 'North Indian', 'Chinese', 'Street Food', 'Healthy', 'Seafood', 'Biryani', 'Desserts'].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Price per dish<select value={filters.max_price} onChange={(e) => set('max_price', e.target.value)}><option value="">Any</option><option value="150">Under ₹150</option><option value="300">Under ₹300</option><option value="500">Under ₹500</option></select></label>
        <label>Rating<select value={filters.min_rating} onChange={(e) => set('min_rating', e.target.value)}><option value="">Any</option><option value="4">4.0 and up</option><option value="4.5">4.5 and up</option></select></label>
        <label>Delivery<select value={filters.max_eta_minutes} onChange={(e) => set('max_eta_minutes', e.target.value)}><option value="">Any</option><option value="30">30 min</option><option value="45">45 min</option></select></label>
        <label className="check"><input type="checkbox" checked={filters.veg_only} onChange={(e) => set('veg_only', e.target.checked)} />Veg only</label>
      </div>
      <ErrorLine text={error} />
      {list === null ? <p>Loading restaurants…</p> : !list.length ? <p>No restaurant matches. Remove a filter to see more.</p> : (
        <ul className="restaurants">{list.map((r) => (
          <li key={r.restaurant_id}><button onClick={() => open(r.restaurant_id)}>
            <span className="r-name">{r.name}</span>
            <span>{r.cuisine}</span>
            <span className="r-dishes">{r.matching_dishes.slice(0, 3).map((d: any) => d.name).join(', ')}</span>
            <span className="r-rating">{r.rating} ★</span>
            <span className="r-eta">{r.eta_minutes} min</span>
          </button></li>
        ))}</ul>
      )}
    </main>
  );
}
