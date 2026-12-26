import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, type User } from './api';
import { Auth } from './Auth';
import { Genie } from './Genie';
import { Browse } from './Browse';
import { Orders } from './Orders';
import { Profile } from './Profile';
import { Join } from './Join';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/figtree';
import './styles.css';

const TABS = [['genie', 'Genie'], ['browse', 'Browse'], ['orders', 'Orders'], ['profile', 'Profile']] as const;
type Tab = (typeof TABS)[number][0];

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>((location.hash.slice(1) as Tab) || 'genie');
  const code = location.pathname.match(/^\/join\/([\w-]+)$/)?.[1];
  useEffect(() => { if (!code) api('/me').then((d) => setUser(d.user)).catch(() => setUser(null)); }, [code]);

  if (code) return <Join code={code} />;
  if (user === undefined) return <p className="loading">Loading…</p>;
  if (!user) return <Auth onIn={setUser} />;
  const go = (t: Tab) => { location.hash = t; setTab(t); };
  return (
    <div className="shell">
      <nav>
        <p className="wordmark">twiggy <span>Genie</span></p>
        <div className="tabs">{TABS.map(([id, label]) => <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}>{label}</button>)}</div>
        <button className="link" onClick={async () => { await api('/logout', {}); setUser(null); }}>Log out</button>
      </nav>
      {tab === 'genie' && <Genie user={user} />}
      {tab === 'browse' && <Browse />}
      {tab === 'orders' && <Orders />}
      {tab === 'profile' && <Profile user={user} onSaved={setUser} />}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
