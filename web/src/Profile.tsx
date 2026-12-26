import { useState, type FormEvent } from 'react';
import { api, type User } from './api';
import { ErrorLine } from './ui';

const DIETS = [['veg', 'Vegetarian'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'], ['nonveg', 'Non-vegetarian']];
const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];

export function ProfileFields({ user }: { user?: User }) {
  return (
    <>
      <label>Name<input name="name" required maxLength={60} defaultValue={user?.name} autoComplete="name" /></label>
      <div className="row">
        <label>Diet<select name="diet" defaultValue={user?.diet ?? 'veg'}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>City<select name="city" defaultValue={user?.city ?? 'Bengaluru'}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      </div>
      <fieldset><legend>Allergies</legend>
        <div className="chips">{ALLERGENS.map((a) => (
          <label key={a} className="check"><input type="checkbox" name="allergens" value={a} defaultChecked={user?.allergens.includes(a)} />{a.replace('_', ' ')}</label>
        ))}</div>
      </fieldset>
      <label>Delivery address<input name="address" maxLength={200} defaultValue={user?.address} placeholder="Flat, street, area" autoComplete="street-address" /></label>
      <label>Usual budget per order (₹)<input name="budget" type="number" min={50} max={100000} defaultValue={user?.budget ?? 500} required /></label>
    </>
  );
}
export const readProfile = (f: FormData) => ({
  name: f.get('name'), diet: f.get('diet'), city: f.get('city'), address: f.get('address') ?? '',
  budget: Number(f.get('budget')), allergens: f.getAll('allergens'),
});

export function Profile({ user, onSaved }: { user: User; onSaved: (u: User) => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [token, setToken] = useState('');
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setError(''); setNote('');
    try { onSaved((await api('/me', readProfile(new FormData(e.currentTarget)), 'PUT')).user); setNote('Profile saved'); }
    catch (err) { setError((err as Error).message); }
  };
  const url = `${location.origin}/mcp`;
  return (
    <main className="page narrow">
      <h1>Your profile</h1>
      <form onSubmit={save}>
        <ProfileFields user={user} />
        <ErrorLine text={error} />
        <div className="inline"><button className="primary">Save profile</button><span role="status">{note}</span></div>
      </form>
      <h2>Order from your own assistant</h2>
      <p>Connect Claude, Cursor or MCP Inspector to Twiggy. It gets your diet, allergies and cart, and nobody else's.</p>
      <p><code>{url}</code></p>
      <button onClick={async () => setToken((await api('/me/mcp-token', {})).token)}>Create access token</button>
      {token && (<>
        <p>Copy it now. It is shown only once.</p>
        <pre>{token}</pre>
        <pre>{`npx mcp-remote ${url} --header "Authorization: Bearer ${token}"`}</pre>
      </>)}
    </main>
  );
}
