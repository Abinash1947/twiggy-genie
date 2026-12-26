export interface User { id: number; name: string; email: string | null; diet: string; allergens: string[]; budget: number; city: string; address: string; }
export interface CartLine { dish_id: string; name: string; qty: number; unit_price: number; line_total: number; veg_type: string; spice_level: number; added_by: string | null; }
export interface Cart { restaurant_id: string | null; restaurant_name: string | null; items: CartLine[]; item_count: number; total: number; eta_minutes: number | null; over_budget: boolean; budget: number; group_code: string | null; exclude_allergens: string[]; }
export interface Order { order_id: string; status: string; restaurant_name: string; total: number; eta_minutes: number; placed_at: string; can_cancel: boolean; items: { name: string; qty: number; price: number }[]; }

export const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const nice = (s: string) => s.replace(/_/g, ' ').toLowerCase();

export async function api<T = any>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method, headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? 'The server did not respond. Try again.');
  return data as T;
}

/** POST /api/chat answers with a stream of server-sent events. */
export async function streamChat(message: string, on: (e: any) => void) {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error?.message ?? 'Could not reach Genie.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split('\n\n');
    buffer = parts.pop()!;
    for (const p of parts) if (p.startsWith('data: ')) on(JSON.parse(p.slice(6)));
  }
}
