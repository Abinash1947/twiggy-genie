import type { Queryable } from './db.ts';
import type { User } from './auth.ts';
import { AppError } from './errors.ts';
import { config } from './config.ts';
import { distanceKm, normalizeCity, travelMinutes } from './geo.ts';
import { blockReason, normalizeAllergens, stricterDiet, type Diet } from './safety.ts';
import { sanitizeText } from './sanitize.ts';

export interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface DishRow {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

const CATEGORY: [RegExp, string][] = [
  [/brownie|custard|gulab jamun|rasmalai|chikki/i, 'dessert'],
  [/pani puri|bhel|dabeli|vada pav|medu vada|kathi roll|sprouts chaat/i, 'snack'],
  [/dosa|idli|upma|paratha/i, 'breakfast'],
];
export const categoryOf = (name: string) => CATEGORY.find(([re]) => re.test(name))?.[1] ?? 'main';
export const baseName = (name: string) => name.replace(/\s*\(.*\)$/, '');
const isLight = (d: DishRow) => d.spice_level <= 2 && /salad|bowl|khichdi|sprouts|idli|upma|lemon rice|custard/i.test(d.name);

/** open_hours is IST, e.g. "18:00-02:00" wraps past midnight. */
export function withinHours(hours: string, now = new Date()): boolean {
  const [from, to] = hours.split('-').map((t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; });
  const ist = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  return from <= to ? ist >= from && ist < to : ist >= from || ist < to;
}
export const isOpenNow = (r: Pick<RestaurantRow, 'is_open' | 'open_hours'>) =>
  r.is_open && (!config.enforceOpenHours || withinHours(r.open_hours));

export const etaFor = (user: Pick<User, 'lat' | 'lng'>, r: Pick<RestaurantRow, 'lat' | 'lng'>, prep: number) =>
  prep + travelMinutes(distanceKm(user, r));

export interface SearchFilters {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number; category?: string; light?: boolean;
  diet?: Diet; exclude_allergens?: string[]; include_closed?: boolean; city?: string; limit?: number;
}

export function publicDish(d: DishRow, eta?: number) {
  return {
    dish_id: d.id, restaurant_id: d.restaurant_id, name: sanitizeText(d.name), price: d.price, veg_type: d.veg_type,
    jain_friendly: d.jain_friendly, spice_level: d.spice_level, allergens: d.allergens, category: categoryOf(d.name),
    rating: Math.round(d.rating * 10) / 10, prep_minutes: d.prep_minutes, ...(eta !== undefined && { eta_minutes: eta }),
  };
}
export function publicRestaurant(r: RestaurantRow, user: Pick<User, 'lat' | 'lng'>) {
  return {
    restaurant_id: r.id, name: sanitizeText(r.name), city: r.city, cuisine: r.cuisine, description: sanitizeText(r.description),
    rating: Math.round(r.rating * 10) / 10, price_band: r.price_band, open_hours: r.open_hours, is_open: isOpenNow(r),
    distance_km: Math.round(distanceKm(user, r) * 10) / 10,
  };
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

/**
 * Restaurants with the dishes that match. Dishes that break the user's diet or allergens are
 * never returned, whatever the filters say: callers can tighten the rules but not loosen them.
 */
export async function search(q: Queryable, user: User, f: SearchFilters) {
  const city = f.city ? normalizeCity(f.city) : user.city;
  if (!city) throw new AppError('UNKNOWN_CITY', 'Twiggy does not deliver in that city.');
  const diet = stricterDiet(user.diet, f.veg_only ? 'veg' : f.diet);
  const allergens = [...new Set([...user.allergens, ...normalizeAllergens(f.exclude_allergens)])];
  const restaurants = await q.query<RestaurantRow>('SELECT * FROM restaurants WHERE city=$1', [city]);
  const dishes = await q.query<DishRow>(
    'SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1', [city]);
  const terms = words(f.query ?? '');
  const dishHit = (d: DishRow) => { const hay = words(d.name); return terms.every((t) => hay.includes(t)); };
  // A dish search stays a dish search: "biryani" must not return pani puri from "Biryani Express".
  // Restaurant names are only searched when no dish in the city has that name.
  const byName = terms.length > 0 && !dishes.some(dishHit);
  const out: (ReturnType<typeof publicRestaurant> & { eta_minutes: number; match_count: number; matching_dishes: ReturnType<typeof publicDish>[] })[] = [];
  for (const r of restaurants) {
    if (!f.include_closed && !isOpenNow(r)) continue;
    if (f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) continue;
    if (f.min_rating && r.rating < f.min_rating - 0.001) continue;
    const restaurantHit = byName && words(r.name).join(' ').includes(terms.join(' '));
    const matches = dishes.filter((d) => {
      if (d.restaurant_id !== r.id || blockReason(d, diet, allergens)) return false;
      if (f.max_price !== undefined && d.price > f.max_price) return false;
      if (f.min_spice !== undefined && d.spice_level < f.min_spice) return false;
      if (f.max_spice !== undefined && d.spice_level > f.max_spice) return false;
      if (f.category && categoryOf(d.name) !== f.category) return false;
      if (f.light && !isLight(d)) return false;
      if (f.max_eta_minutes !== undefined && etaFor(user, r, d.prep_minutes) > f.max_eta_minutes) return false;
      if (terms.length && !restaurantHit && !dishHit(d)) return false;
      return true;
    }).sort((a, b) => b.rating - a.rating || a.price - b.price);
    if (!matches.length) continue;
    const eta = Math.min(...matches.map((d) => etaFor(user, r, d.prep_minutes)));
    out.push({
      ...publicRestaurant(r, user), eta_minutes: eta, match_count: matches.length,
      matching_dishes: matches.slice(0, 5).map((d) => publicDish(d, etaFor(user, r, d.prep_minutes))),
    });
  }
  const score = (x: (typeof out)[number]) => x.matching_dishes[0].rating * 2 + x.rating - x.eta_minutes / 30;
  out.sort((a, b) => score(b) - score(a) || a.restaurant_id.localeCompare(b.restaurant_id));
  return out.slice(0, f.limit ?? 8);
}

export async function getRestaurant(q: Queryable, id: string): Promise<RestaurantRow> {
  const [r] = await q.query<RestaurantRow>('SELECT * FROM restaurants WHERE id=$1', [id]);
  if (!r) throw new AppError('RESTAURANT_NOT_FOUND', `No restaurant with id ${id}.`, 404);
  return r;
}
export async function getDish(q: Queryable, id: string): Promise<DishRow> {
  const [d] = await q.query<DishRow>('SELECT * FROM dishes WHERE id=$1', [id]);
  if (!d) throw new AppError('DISH_NOT_FOUND', `No dish with id ${id}.`, 404);
  return d;
}

/** Full menu. Unsafe dishes stay visible but are flagged, so an agent can explain why not. */
export async function menu(q: Queryable, user: User, restaurantId: string) {
  const r = await getRestaurant(q, restaurantId);
  const dishes = await q.query<DishRow>('SELECT * FROM dishes WHERE restaurant_id=$1 ORDER BY id', [restaurantId]);
  return {
    restaurant: publicRestaurant(r, user),
    dishes: dishes.map((d) => {
      const block = blockReason(d, user.diet, user.allergens);
      return { ...publicDish(d, etaFor(user, r, d.prep_minutes)), orderable: !block && isOpenNow(r), blocked_reason: block?.message ?? null };
    }),
  };
}
