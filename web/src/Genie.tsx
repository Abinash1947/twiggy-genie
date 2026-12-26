import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, inr, nice, streamChat, type Cart, type User } from './api';
import { Ticket } from './Ticket';
import { canListen, listen, speak } from './voice';

interface Step { id: string; name: string; args: unknown; ok?: boolean; summary?: string; ms?: number; }
interface Msg { role: 'user' | 'assistant' | 'status'; content: string; steps?: Step[]; preview?: any; }

const TOOL: Record<string, string> = {
  search_restaurants: 'Searching restaurants', get_menu: 'Reading the menu', add_to_cart: 'Updating your cart', view_cart: 'Checking your cart',
  preview_order: 'Preparing the bill', place_order: 'Placing the order', track_order: 'Tracking the order', cancel_order: 'Cancelling the order',
};

function Trace({ steps }: { steps: Step[] }) {
  const running = steps.find((s) => s.ok === undefined);
  return (
    <details className="trace">
      <summary>{running ? `${TOOL[running.name] ?? running.name}…` : `${steps.length} step${steps.length > 1 ? 's' : ''} taken`}</summary>
      <ol>{steps.map((s) => (
        <li key={s.id} className={s.ok === false ? 'failed' : ''}>
          <span>{TOOL[s.name] ?? s.name}</span>
          <span>{s.summary ?? 'working'}</span>
          <code>{s.name}({JSON.stringify(s.args)}){s.ms !== undefined && ` took ${s.ms} ms`}</code>
        </li>
      ))}</ol>
    </details>
  );
}

export function Genie({ user }: { user: User }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<{ heading: string; items: string[] }>({ heading: 'What are you eating?', items: [] });
  const [mic, setMic] = useState(false);
  const [lang, setLang] = useState('en-IN');
  const [voiceReply, setVoiceReply] = useState(false);
  const [sheet, setSheet] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const watching = useRef(new Map<string, EventSource>());

  const refreshCart = useCallback(() => api<Cart>('/cart').then(setCart).catch(() => {}), []);

  /** Status changes are pushed by the server and written into the chat. */
  const watch = useCallback((orderId: string) => {
    if (watching.current.has(orderId)) return;
    const es = new EventSource(`/api/orders/${orderId}/events`);
    let first = true;
    es.onmessage = (ev) => {
      const o = JSON.parse(ev.data);
      if (!first) setMsgs((m) => [...m, { role: 'status', content: `${o.order_id} is ${nice(o.status)}` }]);
      first = false;
      if (o.status === 'DELIVERED' || o.status === 'CANCELLED') es.close();
    };
    watching.current.set(orderId, es);
  }, []);

  useEffect(() => {
    void api('/chat').then((d) => setMsgs(d.messages));
    void api('/suggestions').then(setIdeas).catch(() => {});
    void api('/orders').then((d) => d.orders.filter((o: any) => !['DELIVERED', 'CANCELLED'].includes(o.status)).forEach((o: any) => watch(o.order_id)));
    void refreshCart();
    // Friends and outside assistants change the cart too.
    const poll = setInterval(refreshCart, 5000);
    const open = watching.current;
    return () => { clearInterval(poll); open.forEach((es) => es.close()); open.clear(); };
  }, [refreshCart, watch]);

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [msgs]);

  const send = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true); setInput(''); setSheet(false);
    setMsgs((m) => [...m, { role: 'user', content: text }, { role: 'assistant', content: '', steps: [] }]);
    const patch = (fn: (m: Msg) => Msg) => setMsgs((all) => {
      const i = all.map((x) => x.role).lastIndexOf('assistant');
      return all.map((m, j) => (j === i ? fn(m) : m));
    });
    let spoken = '';
    try {
      await streamChat(text, (e) => {
        if (e.type === 'text') { spoken += e.text; patch((m) => ({ ...m, content: m.content + e.text })); }
        if (e.type === 'tool_call') patch((m) => ({ ...m, steps: [...(m.steps ?? []), { id: e.id, name: e.name, args: e.args }] }));
        if (e.type === 'tool_result') {
          patch((m) => ({ ...m, steps: m.steps?.map((s) => (s.id === e.id ? { ...s, ok: e.ok, summary: e.summary, ms: e.ms } : s)) }));
          void refreshCart();
        }
        if (e.type === 'preview') patch((m) => ({ ...m, preview: e.preview }));
        if (e.type === 'order') watch(e.order.order_id);
      });
      if (voiceReply) speak(spoken);
    } catch (e) {
      patch((m) => ({ ...m, content: (e as Error).message }));
    } finally {
      setBusy(false);
      void refreshCart();
    }
  };

  const lastIndex = msgs.map((m) => m.role).lastIndexOf('assistant');
  return (
    <main className="genie">
      <section className="chat">
        <div className="log" ref={log} aria-live="polite">
          {!msgs.length && (
            <div className="welcome">
              <h1>{ideas.heading}</h1>
              <p>Hi {user.name.split(' ')[0]}. Ask in English or Hinglish. I only show food that fits your diet{user.allergens.length ? ` and leaves out ${user.allergens.join(', ').replace(/_/g, ' ')}` : ''}.</p>
              <div className="chips">{ideas.items.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
            </div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              {!!m.steps?.length && <Trace steps={m.steps} />}
              {m.content && <p>{m.content}</p>}
              {m.preview && (
                <div className="bill">
                  <ul>{m.preview.cart.items.map((l: any) => <li key={l.dish_id + l.added_by}><span>{l.qty} × {l.name}</span><span>{inr(l.line_total)}</span></li>)}</ul>
                  <p className="bill-total"><span>Total</span><span>{inr(m.preview.cart.total)}</span></p>
                  {i === lastIndex && !busy && (
                    <div className="inline">
                      <button className="primary" onClick={() => send('yes')}>{m.preview.status === 'ready' ? 'Yes, place order' : 'Yes, I want this much'}</button>
                      <button onClick={() => send('no')}>Not now</button>
                    </div>
                  )}
                </div>
              )}
              {busy && i === lastIndex && !m.content && !m.steps?.length && <p className="thinking">Thinking…</p>}
            </div>
          ))}
        </div>
        <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(input); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Two masala dosas, not too spicy" aria-label="Message Genie" maxLength={1000} />
          {canListen && (
            <button type="button" className={mic ? 'mic live' : 'mic'} aria-pressed={mic} disabled={busy || mic}
              onClick={() => { setMic(true); listen(lang, (t) => void send(t), () => setMic(false)); }}>{mic ? 'Listening' : 'Speak'}</button>
          )}
          <button className="primary" disabled={busy || !input.trim()}>Send</button>
        </form>
        <div className="options">
          {canListen && <label>Voice input <select value={lang} onChange={(e) => setLang(e.target.value)}><option value="en-IN">English</option><option value="hi-IN">Hindi</option></select></label>}
          <label className="check"><input type="checkbox" checked={voiceReply} onChange={(e) => setVoiceReply(e.target.checked)} />Read replies aloud</label>
          <button className="link" disabled={busy} onClick={async () => { await api('/chat', {}, 'DELETE'); setMsgs([]); }}>New chat</button>
        </div>
      </section>
      <div className={sheet ? 'side open' : 'side'}>
        <button className="sheet-toggle" onClick={() => setSheet(!sheet)} aria-expanded={sheet}>
          <span>{cart?.item_count ? `${cart.item_count} in your cart` : 'Your cart is empty'}</span><b>{cart?.item_count ? inr(cart.total) : ''}</b>
        </button>
        <Ticket cart={cart} onCart={setCart} busy={busy} onCheckout={() => send('show my cart')} />
      </div>
    </main>
  );
}
