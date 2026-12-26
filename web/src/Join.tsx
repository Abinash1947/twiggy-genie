import { useEffect, useState } from 'react';
import { api, inr } from './api';
import { ErrorLine, VegMark } from './ui';

/** What a friend sees from a group link. No account needed. */
export function Join({ code }: { code: string }) {
  const [data, setData] = useState<any>(null);
  const [name, setName] = useState('');
  const [diet, setDiet] = useState('nonveg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const load = () => api(`/group/${code}`).then(setData).catch((e) => setError(e.message));
  useEffect(() => { void load(); }, [code]);

  const add = async (dish: any) => {
    setError(''); setNote('');
    if (!name.trim()) return setError('Enter your name first.');
    try {
      await api(`/group/${code}`, { name: name.trim(), diet, allergens, dish_id: dish.dish_id, quantity: 1 });
      setNote(`${dish.name} added to ${data.host}'s cart.`);
      void load();
    } catch (e) { setError((e as Error).message); }
  };
  if (!data) return <main className="page narrow"><h1>Group order</h1><ErrorLine text={error} />{!error && <p>Loading…</p>}</main>;
  return (
    <main className="page narrow">
      <h1>{data.host} is ordering from {data.restaurant.name}</h1>
      <p>Add what you'd like. {data.host} pays and places the order.</p>
      <div className="row">
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} /></label>
        <label>Your diet<select value={diet} onChange={(e) => setDiet(e.target.value)}><option value="nonveg">Non-vegetarian</option><option value="eggetarian">Eggetarian</option><option value="veg">Vegetarian</option><option value="jain">Jain</option></select></label>
      </div>
      <fieldset><legend>Your allergies</legend><div className="chips">{['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'].map((a) => (
        <label key={a} className="check"><input type="checkbox" checked={allergens.includes(a)} onChange={(e) => setAllergens(e.target.checked ? [...allergens, a] : allergens.filter((x) => x !== a))} />{a.replace('_', ' ')}</label>
      ))}</div></fieldset>
      <p role="status" className="toast">{note}</p><ErrorLine text={error} />
      {!!data.items.length && <p className="muted">In the cart: {data.items.map((i: any) => `${i.qty} × ${i.name} (${i.added_by})`).join(', ')}</p>}
      <ul className="menu">{data.dishes.map((d: any) => {
        const bad = d.allergens.some((a: string) => allergens.includes(a)) || (diet === 'veg' && d.veg_type !== 'veg') || (diet === 'jain' && (d.veg_type !== 'veg' || !d.jain_friendly)) || (diet === 'eggetarian' && d.veg_type === 'nonveg');
        return (
          <li key={d.dish_id} className={bad ? 'blocked' : ''}>
            <VegMark type={d.veg_type} />
            <div><h3>{d.name}</h3><p>{inr(d.price)}</p><p className="allergens">{d.allergens.length ? `Has ${d.allergens.join(', ').replace(/_/g, ' ')}` : 'No listed allergens'}</p></div>
            <button disabled={bad} onClick={() => add(d)}>Add</button>
          </li>
        );
      })}</ul>
    </main>
  );
}
