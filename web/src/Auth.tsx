import { useState, type FormEvent } from 'react';
import { api, type User } from './api';
import { ProfileFields, readProfile } from './Profile';
import { ErrorLine } from './ui';

export function Auth({ onIn }: { onIn: (u: User) => void }) {
  const [signup, setSignup] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (path: string, body: unknown) => {
    setBusy(true); setError('');
    try { onIn((await api<{ user: User }>(path, body)).user); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const creds = { email: f.get('email'), password: f.get('password') };
    void run(signup ? '/signup' : '/login', signup ? { ...creds, ...readProfile(f) } : creds);
  };
  return (
    <main className="auth">
      <section className="auth-pitch">
        <p className="wordmark">twiggy <span>Genie</span></p>
        <h1>Say what you feel like eating.</h1>
        <p>Genie finds it, checks it against your diet and allergies, and shows you the bill. Nothing is ordered until you say yes.</p>
        <blockquote>“Something spicy under ₹300 in 30 minutes. No peanuts, I'm vegetarian.”</blockquote>
      </section>
      <section className="auth-form">
        <h2>{signup ? 'Create your account' : 'Log in'}</h2>
        <form onSubmit={submit}>
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>Password<input name="password" type="password" required minLength={signup ? 8 : 1} autoComplete={signup ? 'new-password' : 'current-password'} /></label>
          {signup && <ProfileFields />}
          <ErrorLine text={error} />
          <button className="primary" disabled={busy}>{signup ? 'Create account' : 'Log in'}</button>
        </form>
        {!signup && (
          <div className="demo">
            <p>Try it without signing up</p>
            <button onClick={() => run('/login', { email: 'demo@twiggy.test', password: 'twiggy-demo-123' })}>Vegetarian, peanut allergy, Bengaluru</button>
            <button onClick={() => run('/login', { email: 'mumbai@twiggy.test', password: 'twiggy-demo-123' })}>Eats everything, Mumbai</button>
          </div>
        )}
        <button className="link" onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'I already have an account' : 'Create an account'}</button>
      </section>
    </main>
  );
}
