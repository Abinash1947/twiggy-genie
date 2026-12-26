/** Ideas for the empty chat, from the time of day in India and the local weather. */
import type { User } from './auth.ts';

const cache = new Map<string, { at: number; weather: { temp: number; rain: boolean } | null }>();

async function weather(user: User) {
  const hit = cache.get(user.city);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.weather;
  let value: { temp: number; rain: boolean } | null = null;
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${user.lat}&longitude=${user.lng}&current=temperature_2m,precipitation`, { signal: AbortSignal.timeout(2000) });
    const { current } = (await res.json()) as any;
    value = { temp: current.temperature_2m, rain: current.precipitation > 0 };
  } catch { /* Suggestions still work from the time of day. */ }
  cache.set(user.city, { at: Date.now(), weather: value });
  return value;
}

export async function suggestions(user: User, now = new Date()) {
  const hour = (now.getUTCHours() + 5 + (now.getUTCMinutes() + 30 >= 60 ? 1 : 0)) % 24;
  const w = await weather(user);
  const meal = hour >= 5 && hour < 11 ? 'breakfast' : hour >= 11 && hour < 16 ? 'lunch' : hour >= 16 && hour < 19 ? 'snack' : hour >= 19 && hour < 23 ? 'dinner' : 'late';
  const heading = w?.rain ? `It's raining in ${user.city}. Something hot?` :
    { breakfast: 'What’s for breakfast?', lunch: 'What’s for lunch?', snack: 'Time for a snack?', dinner: 'What’s for dinner?', late: 'Still hungry?' }[meal];
  const first = w?.rain ? 'Something spicy and hot' : w && w.temp >= 32 ? 'A light meal for a hot day' :
    { breakfast: 'A dosa for breakfast', lunch: 'A light lunch', snack: 'A snack under ₹200', dinner: `Dinner under ₹${user.budget}`, late: 'Something that arrives in 30 minutes' }[meal];
  return { heading, items: [first, 'Kuch meetha, 200 ke andar', 'Something spicy under ₹300', 'My usual'] };
}
